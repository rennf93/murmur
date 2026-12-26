// What only the computer of a session knows: what its owner typed into it, and how its repositories stand. Read only.
import { access, open, opendir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { clean } from './models.js';
import { HANDOFF_ITEMS, HANDOFF_TEXT } from './protocol.js';
import type { HandoffList, HandoffLocal, HandoffResult, HandoffTree } from './protocol.js';
import { ENTRIES_MAX, git, repoAt } from './work.js';
import type { GitOptions, Repo } from './work.js';

// Of all transcripts together.
const TYPED_BYTES = 1024 ** 3;
const MARK = '"origin":{"kind":"human"';
const SAME_MS = 60_000;
const REPO_MS = 2000;
const RUN_MS = 5000;
const AT_ONCE = 8;
const COMMITS = 5;
const DIRTY = 8;
const NAMES = 10;
const FILES = 8;

export interface LocalOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  now?: number;
  repoMs?: number;
  runMs?: number;
  typedBytes?: number;
}

type Fields = Record<string, unknown>;
const fieldsOf = (v: unknown): Fields => (typeof v === 'object' && v !== null ? (v as Fields) : {});

interface Typed {
  at: number;
  queued: boolean;
  text: string;
}

// A tag that is never closed takes the rest with it.
const TAGS = /<(system-reminder|bash-stdout|bash-stderr|bash-input|pasted_content)(?=[\s>])[^>]*>([\s\S]*?)(<\/\1(?=[\s>])[^>]*>|$)/g;

function said(content: unknown): string {
  const parts = Array.isArray(content) ? content.map(fieldsOf).filter((p) => p.type === 'text').map((p) => p.text) : [content];
  const text = parts.filter((t): t is string => typeof t === 'string').join('\n');
  if (/^\s*<command-(name|message)>/.test(text)) return '';
  const own = text.replace(TAGS, (_all, tag: string, inner: string, closed: string) => {
    if (tag === 'pasted_content') return '[pasted text left out]';
    return tag === 'bash-input' && closed !== '' ? 'ran: ' + inner : '';
  });
  // A picture alone says nothing.
  return /^(\s*\[Image[^\]]*\])*\s*$/.test(own) ? '' : clean(own);
}

// The record itself says who typed it: the same words inside a text of others do not count.
function typedIn(line: string): Typed | null {
  let record: Fields;
  try {
    record = fieldsOf(JSON.parse(line));
  } catch {
    return null;
  }
  const attachment = fieldsOf(record.attachment);
  const queued = record.type === 'attachment' && attachment.type === 'queued_command';
  if (!queued && record.type !== 'user') return null;
  const origin = fieldsOf(queued ? (attachment.origin ?? record.origin) : record.origin);
  const marks = [record, attachment];
  if (origin.kind !== 'human' || marks.some((m) => m.textNotTyped || m.promptSource === 'suggestion_accepted')) return null;
  const at = Date.parse(String(record.timestamp));
  const text = said(queued ? attachment.prompt : fieldsOf(record.message).content);
  return text === '' || Number.isNaN(at) ? null : { at, queued, text };
}

// As bytes: a transcript can be hundreds of megabytes, and only the marked lines are parsed.
async function bytesOf(file: string, max: number): Promise<Buffer> {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, max);
    const bytes = Buffer.allocUnsafe(length);
    let got = 0;
    // One read may give less than asked; none at all means the file got shorter.
    for (let read = 1; read > 0 && got < length; got += read) {
      ({ bytesRead: read } = await handle.read(bytes, got, length - got, size - length + got));
    }
    return bytes.subarray(0, got);
  } finally {
    await handle.close();
  }
}

function cutText(at: number, text: string): { at: number; text: string; cut?: true } {
  if (text.length <= HANDOFF_TEXT) return { at, text };
  return { at, text: text.slice(0, HANDOFF_TEXT).replace(/[\uD800-\uDBFF]$/, ''), cut: true };
}

// The newest file first, and of each its last bytes, as many as are left.
async function typedWords(files: string[], since: number, opts: LocalOptions): Promise<HandoffLocal['typed']> {
  const found: Typed[] = [];
  let left = opts.typedBytes ?? TYPED_BYTES;
  let read = false;
  for (const file of files) {
    const bytes = await bytesOf(file, left).catch(() => undefined);
    if (bytes === undefined) continue;
    read = true;
    left -= bytes.length;
    for (let at = bytes.indexOf(MARK); at >= 0;) {
      const end = bytes.indexOf(10, at);
      const stop = end < 0 ? bytes.length : end;
      const typed = typedIn(bytes.toString('utf8', bytes.lastIndexOf(10, at) + 1, stop));
      if (typed !== null && typed.at >= since) found.push(typed);
      at = bytes.indexOf(MARK, stop);
    }
  }
  if (!read) return undefined;
  found.sort((a, b) => b.at - a.at);
  // A resumed session can copy its history, and a queued message is noted again when it is taken up.
  const once = found.filter((t, i) => !found.slice(0, i).some((o) => o.text === t.text && (o.at === t.at || (o.queued !== t.queued && o.at - t.at <= SAME_MS))));
  return { total: once.length, items: once.slice(0, HANDOFF_ITEMS).map((t) => cutText(t.at, t.text)) };
}

// Folders with a .git up to two levels below, without hidden ones, node_modules and links.
async function below(folder: string): Promise<string[]> {
  const repos: string[] = [];
  let level = [folder];
  let seen = 0;
  for (let depth = 1; depth <= 2; depth += 1) {
    const next: string[] = [];
    for (const dir of level) {
      try {
        for await (const entry of await opendir(dir)) {
          if (seen === ENTRIES_MAX) break;
          seen += 1;
          if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') next.push(join(dir, entry.name));
        }
      } catch {
        // A folder that cannot be listed holds nothing we can show.
      }
    }
    for (const dir of next) {
      if (await access(join(dir, '.git')).then(() => true, () => false)) repos.push(dir);
    }
    level = next;
  }
  return repos;
}

async function pooled<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (next < items.length) await work(items[next++]!);
  }));
}

// A signal that ends with the whole run or after the time of one repository.
async function bounded<T>(total: AbortSignal, ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const one = new AbortController();
  const timer = setTimeout(() => one.abort(), ms);
  try {
    const signal = AbortSignal.any([total, one.signal]);
    const done = await work(signal);
    signal.throwIfAborted();
    return done;
  } finally {
    clearTimeout(timer);
  }
}

interface Head {
  dir: string;
  branch: string | null;
  sha: string;
}

function worktrees(listed: string): Head[] {
  return listed.split('\n\n').flatMap((block) => {
    const lines = block.split('\n');
    const value = (key: string): string | undefined => lines.find((l) => l.startsWith(key + ' '))?.slice(key.length + 1);
    const dir = value('worktree');
    const sha = value('HEAD');
    // Without a commit git names zeros. A folder that was deleted is prunable.
    if (dir === undefined || sha === undefined || /^0+$/.test(sha) || lines.some((l) => l.startsWith('prunable'))) return [];
    return [{ dir, sha, branch: value('branch')?.replace('refs/heads/', '') ?? null }];
  });
}

const PLAIN_LOG = ['log', '--no-show-signature', '--no-color', '--encoding=UTF-8'];

interface Found extends Head {
  repo: Repo;
  at: number;
  title: string;
}

async function recent(repo: Repo, since: number, now: number, opts: GitOptions): Promise<Found[]> {
  const heads = worktrees(await git(repo.dir, ['worktree', 'list', '--porcelain'], opts));
  if (heads.length === 0) return [];
  // One process for all of them: a repository can have more than a hundred worktrees.
  const out = await git(repo.dir, [...PLAIN_LOG, '--no-walk', '--format=%H %ct %s', ...new Set(heads.map((h) => h.sha)), '--'], opts);
  const read = new Map(out.split('\n').map((l) => {
    const [sha = '', time, ...title] = l.split(' ');
    return [sha, { at: Number(time) * 1000, title: clean(title.join(' ')) }] as const;
  }));
  return heads.map((h) => ({ ...h, repo, ...read.get(h.sha)! })).filter((h) => h.at >= since && h.at <= now);
}

async function commitsOf(tree: Found, since: number, opts: GitOptions): Promise<HandoffTree['commits']> {
  const out = await git(tree.dir, [...PLAIN_LOG, '-n', String(COMMITS), '--since=' + new Date(since).toISOString(), '--format=%H %s', tree.sha, '--'], opts);
  return out.split('\n').filter(Boolean).map((l) => ({ sha: l.slice(0, l.indexOf(' ')), title: clean(l.slice(l.indexOf(' ') + 1)) }));
}

async function uncommitted(dir: string, opts: GitOptions): Promise<HandoffList<string>> {
  // fsmonitor is a program of the repository's choice: not run.
  const args = ['-c', 'core.fsmonitor=false', 'status', '--porcelain', '-z', '--untracked-files=normal', '--ignore-submodules=all'];
  const fields = (await git(dir, args, opts)).split('\0').filter(Boolean);
  const names: string[] = [];
  for (let i = 0; i < fields.length; i += 1) {
    names.push(fields[i]!.slice(3));
    // The old name of a renamed or copied file follows.
    if (/^(.[RC]|[RC])/.test(fields[i]!)) i += 1;
  }
  return { total: names.length, items: names.slice(0, NAMES).map(clean) };
}

interface Stand {
  trees: HandoffTree[];
  quiet: number;
  unread: string[];
  // Of every repository and worktree found, for the files that are named.
  dirs: string[];
}

async function standing(folder: string, result: HandoffResult, opts: LocalOptions): Promise<Stand> {
  const home = await realpath(opts.home ?? homedir());
  const total = new AbortController();
  const timer = setTimeout(() => total.abort(), opts.runMs ?? RUN_MS);
  const git_ = (signal: AbortSignal): GitOptions => ({ signal, ...(opts.env ? { env: opts.env } : {}) });
  const within = <T>(work: (o: GitOptions) => Promise<T>): Promise<T> => bounded(total.signal, opts.repoMs ?? REPO_MS, (signal) => work(git_(signal)));
  const unread = new Set<string>();
  const seen = new Set<string>();
  const dirs: string[] = [];
  const found: Array<Found & { commits: HandoffTree['commits'] }> = [];
  let quiet = 0;
  try {
    // Not below the home folder, nor a folder that holds it.
    const here = await realpath(folder);
    const candidates = [here, ...((home + sep).startsWith(here.replace(/\/$/, '') + sep) ? [] : await below(here))];
    await pooled(candidates, async (dir) => {
      let name = clean(basename(dir));
      try {
        total.signal.throwIfAborted();
        await within(async (o) => {
          const repo = await repoAt(dir, o);
          if (repo === null || seen.has(repo.shared)) return;
          seen.add(repo.shared);
          name = clean(repo.name);
          dirs.push(repo.dir);
          const trees = (await recent(repo, result.since, opts.now ?? Date.now(), o)).sort((a, b) => b.at - a.at);
          if (trees.length === 0) quiet += 1;
          for (const [i, tree] of trees.entries()) {
            dirs.push(tree.dir);
            found.push({ ...tree, commits: i === 0 ? await commitsOf(tree, result.since, o) : [{ sha: tree.sha, title: tree.title }] });
          }
        });
      } catch {
        unread.add(name);
      }
    });
    found.sort((a, b) => b.at - a.at);
    const files = new Map<string, HandoffList<string>>();
    await pooled(found.slice(0, DIRTY), async (tree) => {
      try {
        files.set(tree.dir, await within((o) => uncommitted(tree.dir, o)));
      } catch {
        unread.add(clean(tree.repo.name));
      }
    });
    const trees = found.map((t) => ({
      repo: clean(t.repo.name), dir: clean(t.dir), branch: t.branch === null ? null : clean(t.branch), commits: t.commits,
      ...(files.has(t.dir) ? { files: files.get(t.dir)! } : {}),
    }));
    return { trees, quiet, unread: [...unread].sort(), dirs };
  } finally {
    clearTimeout(timer);
  }
}

// Which of the named paths are there. Nothing outside the home folder and the session's folder is looked up.
async function existing(names: string[], folder: string | null, dirs: string[], opts: LocalOptions): Promise<HandoffList<string>> {
  const home = opts.home ?? homedir();
  const roots = [home, ...(folder === null ? [] : [folder, await realpath(folder).catch(() => folder)])].map((r) => resolve(r) + sep);
  const items: string[] = [];
  for (const name of new Set(names)) {
    const bases = name.startsWith('~/') ? [join(home, name.slice(2))]
      : name.startsWith('/') ? [name]
        : (folder === null ? dirs : [folder, ...dirs]).map((dir) => join(dir, name));
    for (const path of bases.map((p) => resolve(p))) {
      if (roots.some((root) => path.startsWith(root)) && (await access(path).then(() => true, () => false))) {
        items.push(clean(name));
        break;
      }
    }
  }
  return { total: items.length, items: items.slice(0, FILES) };
}

export async function handoffLocal(result: HandoffResult, opts: LocalOptions = {}): Promise<HandoffLocal> {
  const session = result.session;
  const folder = session?.here === true ? session.cwd : null;
  const local: HandoffLocal = { trees: [], quiet: 0, unread: [], files: { total: 0, items: [] } };
  // The files of a session of another computer are there, not here.
  if (session && !session.here) return local;
  let dirs: string[] = [];
  // Also when the newest run has no folder.
  const typed = await typedWords(session?.transcripts ?? [], result.since, opts);
  if (typed) local.typed = typed;
  if (folder !== null) {
    // A folder that is gone has no repositories.
    const stand = await standing(folder, result, opts).catch(() => undefined);
    if (stand) {
      ({ dirs } = stand);
      Object.assign(local, { trees: stand.trees, quiet: stand.quiet, unread: stand.unread });
    }
  }
  local.files = await existing(result.files, folder, dirs, opts);
  return local;
}
