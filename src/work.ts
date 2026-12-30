// Finds, on the machine where a session runs, the commits it made and the ones its threads name. Read only.
import { execFile } from 'node:child_process';
import { access, opendir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { connectBroker } from './client.js';
import { getPaths, readToken } from './config.js';
import { WORK_COMMITS_MAX, WORK_FILES_MAX, WORK_HASHES_MAX, WORK_TEXT_MAX } from './protocol.js';
import type { WorkAsk, WorkCommit, WorkMessage } from './protocol.js';

const GIT_MS = 5000;
const RUN_MS = 10_000;
const FOLDERS_MAX = 12;
export const ENTRIES_MAX = 2000;
const LOG_BYTES = 16 * 1024 * 1024;
// A compact transcript is often over 10 MB.
const TRANSCRIPT_BYTES = 256 * 1024 * 1024;
// What the assistant is sent of a transcript.
export const SENT_CHARS = 25_000;
// More than is sent is read: what looks like a key is cut out first, and a key block must be seen from its beginning.
const TRANSCRIPT_CHARS = SENT_CHARS + 10_000;
const BATCH_BYTES = 64 * 1024 * 1024;
const SESSIONS_MAX = 20;
// Only these can be read: older ones are 12 hex characters and have no ref.
const CHECKPOINT = /^[0-9A-Za-z]{26}$/;
// Any line of the message: a squash keeps the trailers of its parts in the middle, where git's trailers do not look.
const TRAILER = /^Entire-Checkpoint:[ \t]*(\S+)[ \t]*$/gm;

export interface GitOptions {
  env?: NodeJS.ProcessEnv;
  limitMs?: number;
  signal?: AbortSignal;
}

function gitBytes(dir: string, args: string[], opts: GitOptions, input = '', maxBuffer = LOG_BYTES): Promise<Buffer> {
  // A hook may have these set, and they would win over the folder.
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_COMMON_DIR: _common, GIT_INDEX_FILE: _index, ...env } = opts.env ?? process.env;
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['--no-pager', '-c', 'diff.orderFile=/dev/null', '-C', dir, ...args], {
      encoding: 'buffer',
      // No fetch, also where a partial clone lacks an object: a git older than GIT_NO_LAZY_FETCH is allowed no transport.
      env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
      timeout: opts.limitMs ?? GIT_MS,
      killSignal: 'SIGKILL',
      maxBuffer,
      ...(opts.signal ? { signal: opts.signal } : {}),
    }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    // git may end before it has read its input. The callback says what went wrong.
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

// What a user's settings could change in what log finds or prints. -z already ends core.quotePath, and no path is given for log.follow.
const AS_ASKED = ['--basic-regexp', '--root', '--no-show-signature', '--no-renames', '--no-relative', '--ignore-submodules=none', '--no-color', '--encoding=UTF-8'];

export const git = async (dir: string, args: string[], opts: GitOptions, input?: string, maxBuffer?: number): Promise<string> =>
  (await gitBytes(dir, args, opts, input, maxBuffer)).toString();

// Many objects in one process. Undefined for a name that is not there. git counts sizes in bytes.
async function objects(dir: string, names: string[], opts: GitOptions): Promise<Array<string | undefined>> {
  if (names.length === 0) return [];
  const out = await gitBytes(dir, ['cat-file', '--batch'], opts, names.join('\n') + '\n', BATCH_BYTES);
  let at = 0;
  return names.map(() => {
    const end = out.indexOf('\n', at);
    const size = /^[0-9a-f]+ [a-z]+ (\d+)$/.exec(out.toString('utf8', at, end))?.[1];
    at = end + 1;
    if (size === undefined) return undefined;
    const content = out.toString('utf8', at, at + Number(size));
    at += Number(size) + 1;
    return content;
  });
}

// So many processes at once.
const AT_ONCE = 8;
export async function pooled<T>(items: T[], work: (item: T) => Promise<void>, atOnce = AT_ONCE): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: atOnce }, async () => {
    while (next < items.length) await work(items[next++]!);
  }));
}

export const plain = (text: string): string => text.replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').slice(0, WORK_TEXT_MAX);

// owner/name from an https, ssh or git@host: address. Only the path is kept, so a login never travels.
export function repoName(origin: string): string | null {
  const path = /^(?:https?|ssh|git):\/\/[^/]*\/(.+)$/.exec(origin)?.[1] ?? /^(?:[^/@]+@)?[^/:]{2,}:(?!\/\/)(.+)$/.exec(origin)?.[1];
  const parts = (path ?? '').replace(/\/+$/, '').replace(/\.git$/, '').split('/').filter(Boolean);
  return parts.length < 2 ? null : plain(parts.slice(-2).join('/'));
}

// Only then can the page link to the commit. Any login before the host is passed over.
const GITHUB = /^(?:(?:https?|ssh|git):\/\/(?:[^/]*@)?github\.com(?::\d+)?\/|(?:[^/@]+@)?github\.com:(?!\/\/))/i;

export interface Repo {
  dir: string;
  // The Git folder worktrees share.
  shared: string;
  name: string;
  github?: true;
}

export async function repoAt(dir: string, opts: GitOptions = {}): Promise<Repo | null> {
  try {
    const [shared = '', top = ''] = (await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel'], opts)).split('\n');
    // Without an origin git ends with 1.
    const origin = await git(dir, ['config', '--get', 'remote.origin.url'], opts).catch(() => '');
    const named = repoName(origin.trim());
    return {
      dir: top,
      shared,
      name: named ?? plain(basename(basename(shared) === '.git' ? dirname(shared) : top)),
      ...(named !== null && GITHUB.test(origin.trim()) ? { github: true as const } : {}),
    };
  } catch {
    return null;
  }
}

// The repository of the folder, else those directly in it.
export async function findRepos(cwd: string, opts: GitOptions = {}): Promise<Repo[]> {
  const own = await repoAt(cwd, opts);
  if (own !== null) return [own];
  // A home folder can hold a great many: only so many are looked at, and the broker is not held meanwhile.
  const names: string[] = [];
  try {
    for await (const entry of await opendir(cwd)) {
      names.push(entry.name);
      if (names.length === ENTRIES_MAX) break;
    }
  } catch {
    return [];
  }
  const found = new Map<string, Repo>();
  for (const name of names.sort()) {
    if (found.size === FOLDERS_MAX) break;
    const sub = join(cwd, name);
    const repo = (await access(join(sub, '.git')).then(() => true, () => false)) ? await repoAt(sub, opts) : null;
    if (repo !== null && !found.has(repo.shared)) found.set(repo.shared, repo);
  }
  return [...found.values()];
}

interface Logged {
  sha: string;
  at: number;
  // When it was first made: a rebase or an amend keeps this and renews `at`.
  authored: number;
  title: string;
  checkpoints: string[];
  files: string[];
}

export async function log(dir: string, which: string[], opts: GitOptions): Promise<Logged[]> {
  const mark = randomUUID();
  const format = '--format=%x00' + mark + '%x00%H%x00%ct%x00%at%x00%s%x00%B%x00';
  const fields = (await git(dir, ['log', ...AS_ASKED, '--name-only', '-z', format, ...which, '--'], opts)).split('\0');
  const commits: Logged[] = [];
  for (let i = 0; i < fields.length; i += 1) {
    if (fields[i] === mark) {
      const [sha = '', time, authored, title = '', body = ''] = fields.slice(i + 1, i + 6);
      commits.push({ sha, at: Number(time) * 1000, authored: Number(authored) * 1000, title: plain(title), checkpoints: [...body.matchAll(TRAILER)].map((m) => m[1]!), files: [] });
      i += 5;
    } else {
      // git puts a line break before the first name.
      const file = fields[i]!.replace(/^\n/, '');
      if (file !== '') commits.at(-1)?.files.push(file);
    }
  }
  return commits;
}

// Which of the hash-like words are commits here: hash to full sha.
async function resolve(dir: string, hashes: string[], opts: GitOptions): Promise<Map<string, string>> {
  if (hashes.length === 0) return new Map();
  const lines = (await git(dir, ['cat-file', '--batch-check'], opts, hashes.join('\n') + '\n')).split('\n');
  return new Map(hashes.flatMap((hash, i) => {
    const sha = /^([0-9a-f]+) commit \d+$/.exec(lines[i]!)?.[1];
    // A branch may be named like a hash.
    return sha?.startsWith(hash) ? [[hash, sha] as const] : [];
  }));
}

type Fields = Record<string, unknown>;
const fieldsOf = (v: unknown): Fields => (typeof v === 'object' && v !== null ? (v as Fields) : {});
const count = (v: unknown): number => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : 0);

// The ref of each checkpoint. Listed, not built: the case of the folder between differs.
async function checkpointRefs(dir: string, ids: string[], opts: GitOptions): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const wanted = new Set(ids);
  const refs = (await git(dir, ['for-each-ref', '--format=%(refname)', 'refs/entire/checkpoints'], opts)).split('\n');
  return new Map(refs.map((ref) => [ref.slice(ref.lastIndexOf('/') + 1), ref] as const).filter(([id]) => wanted.has(id)));
}

interface Checkpoint {
  sessions: string[];
  // The tool of each of the sessions, in the same order; '' when it does not say.
  agents: string[];
  branch: string | null;
  // Null when the checkpoint does not say.
  usage: { fresh: number; cached: number } | null;
}

// Entire keeps what subagents used apart, and the outer counts are often zero then.
function usageOf(v: unknown): Checkpoint['usage'] {
  if (typeof v !== 'object' || v === null) return null;
  const both = [fieldsOf(v), fieldsOf(fieldsOf(v).subagent_tokens)];
  const sum = (...keys: string[]): number => both.reduce((total, u) => total + keys.reduce((n, key) => n + count(u[key]), 0), 0);
  return { fresh: sum('input_tokens', 'cache_creation_tokens', 'output_tokens'), cached: sum('cache_read_tokens') };
}

const UNREADABLE = 'a checkpoint on this computer cannot be read';

// Undefined for a file that is missing or is not JSON.
function json(text: string | undefined): Fields | undefined {
  try {
    return fieldsOf(JSON.parse(text!));
  } catch {
    return undefined;
  }
}

// A string says why a checkpoint cannot be read. Two processes read the files of all of them: a
// repository can hold thousands, and this runs after every turn.
export async function checkpoints(dir: string, ids: string[], opts: GitOptions): Promise<Map<string, Checkpoint | string>> {
  const refs = await checkpointRefs(dir, ids, opts);
  // One that is not here was made on another computer: no reason.
  const read = new Map<string, Checkpoint | string>();
  const listed = [...refs];
  const tops = await objects(dir, listed.map(([, ref]) => ref + ':metadata.json'), opts);
  const readable = listed.flatMap(([id, ref], i) => {
    const meta = json(tops[i]);
    if (meta === undefined) {
      read.set(id, UNREADABLE);
    } else if (!/^v?0\.1[34]\./.test(String(meta.cli_version))) {
      read.set(id, 'checkpoints of Entire ' + plain(String(meta.cli_version)).slice(0, 20) + ' are not read, only 0.13 and 0.14');
    } else {
      const sessions = Array.isArray(meta.sessions) ? Math.min(meta.sessions.length, SESSIONS_MAX) : 0;
      return [{ id, meta, names: Array.from({ length: sessions }, (_, n) => ref + ':' + String(n) + '/metadata.json') }];
    }
    return [];
  });
  const texts = await objects(dir, readable.flatMap((c) => c.names), opts);
  let next = 0;
  for (const { id, meta, names } of readable) {
    const metas = texts.slice(next, (next += names.length)).map(json);
    const named = metas.flatMap((m) => (typeof m?.session_id === 'string' ? [m] : []));
    read.set(id, metas.includes(undefined) ? UNREADABLE : {
      sessions: named.map((m) => plain(m.session_id as string)),
      agents: named.map((m) => (typeof m.agent === 'string' ? plain(m.agent) : '')),
      branch: typeof meta.branch === 'string' ? plain(meta.branch) : null,
      usage: usageOf(meta.token_usage),
    });
  }
  return read;
}

function workCommit(repo: Repo, commit: Logged, read: Map<string, Checkpoint | string>, session: string): WorkCommit {
  const readable = commit.checkpoints.flatMap((id) => {
    const data = read.get(id);
    return typeof data === 'object' ? [{ id, ...data }] : [];
  });
  const used = readable.flatMap((c) => c.usage ?? []);
  const mine = readable.find((c) => c.sessions.includes(session));
  return {
    repo: repo.name,
    ...(repo.github ? { github: true } : {}),
    sha: commit.sha,
    title: commit.title,
    at: commit.at,
    branch: readable.find((c) => c.branch !== null)?.branch ?? null,
    files: commit.files.slice(0, WORK_FILES_MAX).map(plain),
    filesTotal: commit.files.length,
    checkpoint: mine?.id ?? (commit.checkpoints[0] === undefined ? null : plain(commit.checkpoints[0])),
    sessions: [...new Set(readable.flatMap((c) => c.sessions))],
    fresh: used.length ? used.reduce((sum, u) => sum + u.fresh, 0) : null,
    cached: used.length ? used.reduce((sum, u) => sum + u.cached, 0) : null,
  };
}

export type Work = Pick<WorkMessage, 'commits' | 'found' | 'reason'>;

export async function findWork(input: { cwd: string; cliSessionId: string; ask: WorkAsk }, opts: GitOptions = {}): Promise<Work> {
  const bound = { ...opts, signal: opts.signal ?? AbortSignal.timeout(RUN_MS) };
  const asked: WorkCommit[] = [];
  const own: WorkCommit[] = [];
  const found: Work['found'] = [];
  let reason: string | undefined;
  let open = input.ask.hashes.filter((h) => /^[0-9a-f]{7,40}$/.test(h)).slice(0, WORK_HASHES_MAX);
  for (const repo of await findRepos(input.cwd, bound)) {
    try {
      const resolved = await resolve(repo.dir, open, bound);
      const shas = [...new Set(resolved.values())];
      const named = shas.length ? await log(repo.dir, ['--no-walk', ...shas], bound) : [];
      // The excludes come before --all: Entire's own records are no commits of anybody.
      const recent = await log(repo.dir, ['--exclude=refs/entire/*', '--exclude=refs/stash', '--all', '--since=' + new Date(input.ask.since).toISOString(),
        '--grep=^Entire-Checkpoint:'], bound);
      const ids = [...new Set([...named, ...recent].flatMap((c) => c.checkpoints).filter((id) => CHECKPOINT.test(id)))];
      const read = await checkpoints(repo.dir, ids, bound);
      reason ??= [...read.values()].find((data) => typeof data === 'string');
      for (const commit of named) asked.push(workCommit(repo, commit, read, input.cliSessionId));
      for (const commit of recent) {
        const made = workCommit(repo, commit, read, input.cliSessionId);
        if (made.sessions.includes(input.cliSessionId)) own.push(made);
      }
      for (const [hash, sha] of resolved) found.push({ hash, repo: repo.name, sha });
      open = open.filter((hash) => !resolved.has(hash));
    } catch {
      // It does not hide the others, but it is not left out without a word.
      reason ??= 'a repository on this computer cannot be read';
    }
  }
  const all = new Map<string, WorkCommit>();
  for (const commit of [...asked, ...own.sort((a, b) => b.at - a.at)]) all.set(commit.repo + ' ' + commit.sha, commit);
  const commits = [...all.values()].slice(0, WORK_COMMITS_MAX);
  const sent = new Set(commits.map((c) => c.repo + ' ' + c.sha));
  return { commits, found: found.filter((f) => sent.has(f.repo + ' ' + f.sha)), ...(reason === undefined ? {} : { reason }) };
}

// What the compact records of a checkpoint say, without the tool calls: at most the last 100,000 characters.
export async function readTranscript(repoFolder: string, checkpointId: string, opts: GitOptions = {}): Promise<string> {
  const lines: string[] = [];
  let length = 0;
  try {
    const ref = (await checkpointRefs(repoFolder, [checkpointId], opts)).get(checkpointId);
    if (ref === undefined) return '';
    // The numbered folders, one for each session.
    const folders = (await git(repoFolder, ['ls-tree', '--name-only', ref], opts)).split('\n').filter((name) => /^\d+$/.test(name));
    // From the last record backwards until there is enough: a transcript can be many megabytes.
    for (const folder of folders.reverse()) {
      if (length > TRANSCRIPT_CHARS) break;
      const meta = fieldsOf(JSON.parse(await git(repoFolder, ['show', ref + ':' + folder + '/metadata.json'], opts)));
      const start = count(meta.compact_transcript_start);
      const records = (await git(repoFolder, ['show', ref + ':' + folder + '/transcript.jsonl'], opts, '', TRANSCRIPT_BYTES)).split('\n');
      for (let i = records.length - 1; i >= start && length <= TRANSCRIPT_CHARS; i -= 1) {
        const said = spoken(records[i]!);
        if (said === '') continue;
        lines.push(said);
        length += said.length + 1;
      }
    }
  } catch {
    return '';
  }
  return lines.reverse().join('\n').slice(-TRANSCRIPT_CHARS);
}

function spoken(record: string): string {
  let entry: Fields;
  try {
    entry = fieldsOf(JSON.parse(record));
  } catch {
    return '';
  }
  const content = Array.isArray(entry.content) ? entry.content : [{ text: entry.content }];
  const text = content.map((part) => fieldsOf(part).text).filter((t): t is string => typeof t === 'string').join('\n');
  return text === '' ? '' : String(entry.type) + ': ' + text;
}

// The detached child a hook leaves behind. It never throws and is over at the deadline.
export async function runWork(arg: string, opts: GitOptions & { deadlineMs?: number } = {}): Promise<void> {
  const signal = AbortSignal.timeout(opts.deadlineMs ?? RUN_MS);
  const over = new Promise<void>((done) => signal.addEventListener('abort', () => done()));
  await Promise.race([send(arg, { ...opts, signal }).catch(() => {}), over]);
}

async function send(arg: string, opts: GitOptions & { signal: AbortSignal }): Promise<void> {
  const { client, cwd, cliSessionId, ask } = JSON.parse(arg) as { client: WorkMessage['client']; cwd: string; cliSessionId: string; ask: WorkAsk };
  if (typeof cwd !== 'string' || typeof cliSessionId !== 'string') return;
  const work = await findWork({ cwd, cliSessionId, ask }, opts);
  if (work.commits.length === 0 && work.reason === undefined) return;
  const paths = getPaths((opts.env ?? process.env).MURMUR_HOME);
  const conn = await connectBroker({ socketPath: paths.socketPath, token: readToken(paths) });
  opts.signal.addEventListener('abort', () => conn.close());
  try {
    opts.signal.throwIfAborted();
    const msg: Omit<WorkMessage, 'v' | 'id'> = { type: 'work', client, cliSessionId, ...work };
    await conn.request(msg);
  } finally {
    conn.close();
  }
}
