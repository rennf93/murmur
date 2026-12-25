import { execFileSync } from 'node:child_process';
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

  it('updates a commit it knows and never empties what a checkpoint said', async () => {
    await reported(made({ github: true }));
    stop();
    send([made({ title: 'Add the limit', branch: null, checkpoint: null, fresh: null, cached: null, sessions: [] })]);
    expect(listed()).toMatchObject([{ branch: 'main', checkpoint: CHECKPOINT, fresh: 7, cached: 40, sessions: ['ann'] }]);
    expect(listed()[0]).not.toHaveProperty('github');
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
    send([made(), made({ sha: sha('9d17c4e0'), checkpoint: null, sessions: [], at: T0 - 9 * DAY })]);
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

  it('gives one commit with the likely tokens only where it can be asked, else why not', async () => {
    await reported(made({ repo: 'acme/rocket', sha: real }), made({ sha: sha('b1'), title: 'Other', checkpoint: null }));
    expect(await commits.one('acme/rocket', real)).toMatchObject({ why: 'the assistant is off' });
    new AssistantFile(home).update((s) => { s.on = true; });
    assistant.reload();
    expect((await commits.one('acme/rocket', real)).cost).toBeGreaterThan(100);
    expect(await commits.one('acme/rocket', sha('b1'))).toMatchObject({ why: 'no checkpoint of this commit can be read on this computer' });
    // An export asks nothing: no transcript is read, so neither of the two.
    for (const field of ['cost', 'why']) expect(await commits.one('acme/rocket', real, false)).not.toHaveProperty(field);
    await expect(commits.one('acme/rocket', sha('dead'))).rejects.toThrow('unknown commit');
  });
});

describe('what stayed open', () => {
  async function ready(over: Partial<WorkCommit> = {}): Promise<WorkCommit> {
    const c = made({ sha: real, ...over });
    await reported(c);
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
    const c = await ready({ sessions: ['s-far'] });
    expect((await open(c)).ok).toBe(false);
  });

  it('leaves the lines with a password out, and refuses when nothing is left', async () => {
    session('ben', secretRepo);
    const c = await ready({ repo: 'acme/vault', sha: keyed, sessions: ['s-ben'] });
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
    ['seven lines', { open: Array(7).fill('x'), dropped: [] }],
    ['a line of 161 characters', { open: ['x'.repeat(161)], dropped: [] }],
    ['a direction override', { open: [], dropped: ['a\u202eb'] }],
    ['an empty line', { open: [' '], dropped: [] }],
    ['a number', { open: [1], dropped: [] }],
    ['nothing', null],
  ])('asks once more for an answer with %s, then says so', async (_what, answer) => {
    const c = await ready();
    answers = [answer];
    expect(await open(c)).toEqual({ ok: false, reason: 'the answer cannot be read' });
    expect([asked.length, store.openPoints(c.repo, c.sha)]).toEqual([2, null]);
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
