// What only the computer of a session knows: what its owner typed into it, and how its repositories stand. Read only.
import { access, open, opendir, realpath, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
import { questionOf } from './handoff.js';
import { clean, cleanLines } from './models.js';
import { HANDOFF_ITEMS, HANDOFF_NOTES, HANDOFF_SAID, HANDOFF_SHORT, HANDOFF_TEXT } from './protocol.js';
import type { HandoffList, HandoffLocal, HandoffResult, HandoffTree } from './protocol.js';
import { ENTRIES_MAX, git, repoAt } from './work.js';
import type { GitOptions, Repo } from './work.js';

// Of all transcripts together.
const TYPED_BYTES = 1024 ** 3;
// A transcript is read from its end in pieces of this size, back to one from before the period.
const PIECE_BYTES = 32 * 1024 ** 2;
// shortcut: commands are looked at in the newest of these bytes only, each one is parsed. More when the search gets faster.
const SHELL_BYTES = 256 * 1024 ** 2;
const MARK = '"origin":{"kind":"human"';
const CLOSING = '"stop_reason":"end_turn"';
const SUMMARY = '"isCompactSummary":true';
const RESULT = '"toolUseResult":{';
const SHELL = '"name":"Bash"';
const TIME = '"timestamp":"';
// How far below a command its result is looked for: one that was broken off has none.
const NEAR = 16 * 1024 ** 2;
// A file's time and a record's are not taken at the same moment.
const APART_MS = 1000;
// What stands between two words of a command. \0 is a space in a path.
const BETWEEN = /[^\p{L}\p{N}_.~$/{}@+%\0-]+/u;
const SET = /(?:^|[\s;&(])([A-Za-z_]\w*)=["']?([/~][^\s;&"'$]*)/g;
const GONE_TO = /(?:^|[\s;&(])cd\s+["']?([^\s;&|"')]+)/g;
const TEMPORARY = [tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];
// What follows RESULT when a file was written or edited, or a question window answered. Most results are something else.
const WROTE = ['"type":"create"', '"type":"update"', '"filePath"'];
const ASKED = '"questions"';
// The heading of the open work in a summary, and the lines Claude Code puts after it.
const HEADING = /^[ \t]*(?:#+[ \t]*)?(?:\d+\.[ \t]*)?\**Pending Tasks.*$/m;
const ADDED = /^(?:If you need specific details from before compaction|The messages after this summary|Of the tools listed above|Continue the conversation from where it left off)/m;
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
  shellBytes?: number;
  pieceBytes?: number;
  // Folders whose pages a command wrote are not worth a word.
  temporary?: string[];
}

type Fields = Record<string, unknown>;
const fieldsOf = (v: unknown): Fields => (typeof v === 'object' && v !== null ? (v as Fields) : {});

interface Typed {
  at: number;
  queued: boolean;
  text: string;
  re?: string;
  picked?: true;
}

interface Timed { at: number; text: string }

// A tag that is never closed takes the rest with it.
const TAGS = /<(system-reminder|bash-stdout|bash-stderr|bash-input|pasted_content)(?=[\s>])[^>]*>([\s\S]*?)(<\/\1(?=[\s>])[^>]*>|$)/g;

function textOf(content: unknown): string {
  const parts = Array.isArray(content) ? content.map(fieldsOf).filter((p) => p.type === 'text').map((p) => p.text) : [content];
  return parts.filter((t): t is string => typeof t === 'string').join('\n');
}

function said(content: unknown): string {
  const text = textOf(content);
  if (/^\s*<command-(name|message)>/.test(text)) return '';
  const own = text.replace(TAGS, (_all, tag: string, inner: string, closed: string) => {
    if (tag === 'pasted_content') return '[pasted text left out]';
    return tag === 'bash-input' && closed !== '' ? 'ran: ' + inner : '';
  });
  // A picture alone says nothing.
  return /^(\s*\[Image[^\]]*\])*\s*$/.test(own) ? '' : clean(own);
}

// The record itself says who typed it: the same words inside a text of others do not count.
function typedIn(record: Fields): Typed | null {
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

const timeOf = (record: Fields): number => Date.parse(String(record.timestamp));

function recordOf(bytes: Buffer, start: number, stop: number): Fields {
  try {
    return fieldsOf(JSON.parse(bytes.toString('utf8', start, stop)));
  } catch {
    return {};
  }
}

// The lines that hold a mark, each once. after: where the mark ends.
function* marked(bytes: Buffer, mark: string): Generator<{ start: number; stop: number; after: number }> {
  for (let at = bytes.indexOf(mark); at >= 0;) {
    const end = bytes.indexOf(10, at);
    const stop = end < 0 ? bytes.length : end;
    yield { start: bytes.lastIndexOf(10, at) + 1, stop, after: at + mark.length };
    at = bytes.indexOf(mark, stop);
  }
}

// What a turn ended with, or nothing: a subagent's turn and one of thinking alone do not count.
function closingOf(record: Fields): string {
  const message = fieldsOf(record.message);
  return record.type === 'assistant' && message.stop_reason === 'end_turn' && !record.isSidechain ? textOf(message.content) : '';
}

// The newest closing text above a line, also one from before the period.
function closingBefore(bytes: Buffer, line: number): { start: number; text: string } | undefined {
  for (let end = line, at = 0; (at = bytes.subarray(0, end).lastIndexOf(CLOSING)) >= 0; end = bytes.subarray(0, at).lastIndexOf(10) + 1) {
    const start = bytes.subarray(0, at).lastIndexOf(10) + 1;
    const text = closingOf(recordOf(bytes, start, bytes.indexOf(10, at)));
    if (text !== '') return { start, text };
  }
  return undefined;
}

// The answers of a question window, one typed entry each.
function pickedIn(record: Fields): Typed[] {
  const at = timeOf(record);
  return Object.entries(fieldsOf(fieldsOf(record.toolUseResult).answers)).flatMap(([question, answer]) => {
    const text = typeof answer === 'string' ? clean(answer) : '';
    return text === '' ? [] : [{ at, queued: false, text, re: clean(question), picked: true as const }];
  });
}

// Whether nothing above these bytes is needed: their whole records hold a closing text, which the first reply of the period may
// answer, and no time of the period. A record can hold older times beside its own.
function isLast(bytes: Buffer, since: string): boolean {
  const whole = bytes.subarray(bytes.indexOf(10) + 1, bytes.lastIndexOf(10) + 1);
  for (let at = whole.length; (at = whole.subarray(0, at).lastIndexOf(TIME)) >= 0;) {
    if (whole.toString('latin1', at + TIME.length, at + TIME.length + since.length) >= since) return false;
  }
  return whole.includes(CLOSING);
}

// As bytes: a transcript can be hundreds of megabytes, and only the marked lines are parsed.
async function bytesOf(file: string, max: number, since: string, piece: number): Promise<Buffer> {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, max);
    // Takes no memory where nothing is read, and zeros are no record.
    const bytes = Buffer.alloc(length);
    let from = length;
    for (let stop = length; stop > 0; stop = isLast(bytes.subarray(from, stop), since) ? 0 : from) {
      from = Math.max(0, stop - piece);
      // One read may give less than asked; none at all means the file got shorter.
      for (let got = from, read = 1; read > 0 && got < stop; got += read) {
        ({ bytesRead: read } = await handle.read(bytes, got, stop - got, size - length + got));
      }
    }
    return bytes.subarray(from);
  } finally {
    await handle.close();
  }
}

function cutText(at: number, text: string, max = HANDOFF_TEXT): { at: number; text: string; cut?: true } {
  if (text.length <= max) return { at, text };
  return { at, text: text.slice(0, max).replace(/[\uD800-\uDBFF]$/, ''), cut: true };
}

// From the newest summary, what stands under its open work. Cut at a line end.
function notesOf(summary: Timed): HandoffLocal['notes'] {
  const text = cleanLines(summary.text);
  const heading = HEADING.exec(text);
  if (heading === null) return undefined;
  const rest = text.slice(heading.index + heading[0].length);
  const end = rest.search(ADDED);
  const notes = (end < 0 ? rest : rest.slice(0, end)).trim();
  if (notes === '') return undefined;
  const cut = cutText(summary.at, notes, HANDOFF_NOTES);
  return cut.cut ? { ...cut, text: cut.text.replace(/\n[^\n]*$/, '') } : cut;
}

interface Reading {
  typed: Typed[];
  // By time and text: a resumed session copies its records.
  said: Map<string, Timed>;
  pages: Map<string, number>;
  // The pages that shell commands name, with the times of each command and its result.
  named: Map<string, Array<{ from: number; to: number }>>;
  // How many bytes are still looked at for commands.
  room: number;
  summary?: Timed;
}

// Where the Markdown files that a command names can be: below its folder and each one it goes to. A variable that it does
// not set itself to a plain path stays as it is, and no such file exists.
function pagesNamed(command: string, cwd: string, home: string): Set<string> {
  const text = command.replaceAll('\\ ', '\0');
  const values = new Map([['HOME', home], ...[...text.matchAll(SET)].map((m) => [m[1]!, m[2]!] as const)]);
  const plain = (word: string): string => word.replace(/\$(?:(\w+)|\{(\w+)\})/g, (all, bare?: string, braced?: string) => values.get((bare ?? braced)!) ?? all)
    .replace(/^~(?=\/)/, home).replaceAll('\0', ' ');
  const folders = [cwd, ...[...text.matchAll(GONE_TO)].map((m) => resolve(cwd, plain(m[1]!)))];
  const words = text.split(BETWEEN).filter((word) => word.endsWith('.md')).map(plain);
  return new Set(words.flatMap((path) => folders.map((folder) => resolve(folder, path))));
}

// The time of a record without parsing it: there are thousands, and a result can be long.
function timeIn(line: Buffer): number {
  const at = line.lastIndexOf(TIME) + TIME.length;
  return Date.parse(line.toString('latin1', at, line.indexOf('"', at)));
}

// When the result of a call came, NaN without one.
function resultAt(bytes: Buffer, from: number, id: string): number {
  const at = bytes.subarray(from, from + NEAR).indexOf('"tool_use_id":"' + id + '"');
  if (at < 0) return NaN;
  const end = bytes.indexOf(10, from + at);
  return timeIn(bytes.subarray(from + at, end < 0 ? bytes.length : end));
}

// Whether a command wrote what it names only the file's own time tells: see writtenBy.
function commandsIn(all: Buffer, since: number, home: string, into: Reading): void {
  const bytes = all.subarray(Math.max(0, all.length - into.room));
  into.room -= bytes.length;
  for (const { start, stop } of marked(bytes, SHELL)) {
    const line = bytes.subarray(start, stop);
    const from = timeIn(line);
    if (from < since || !line.includes('.md')) continue;
    const record = recordOf(bytes, start, stop);
    const { content } = fieldsOf(record.message);
    if (record.type !== 'assistant' || record.isSidechain || !Array.isArray(content)) continue;
    for (const call of content.map(fieldsOf)) {
      const { command } = fieldsOf(call.input);
      if (call.name !== 'Bash' || typeof command !== 'string') continue;
      const run = { from: from - APART_MS, to: resultAt(bytes, stop, String(call.id)) + APART_MS };
      for (const path of pagesNamed(command, String(record.cwd), home)) into.named.set(path, [...(into.named.get(path) ?? []), run]);
    }
  }
}

// One search for each mark, and a turn for the event loop after it: else git's limits end what has answered.
async function readOne(bytes: Buffer, since: number, home: string, into: Reading): Promise<void> {
  // The closing texts that a short reply has taken: the next one gets none.
  const taken = new Set<number>();
  for (const { start, stop } of marked(bytes, MARK)) {
    const typed = typedIn(recordOf(bytes, start, stop));
    if (typed === null) continue;
    const closing = typed.text.length < HANDOFF_SHORT ? closingBefore(bytes, start) : undefined;
    if (closing !== undefined && !taken.has(closing.start)) {
      taken.add(closing.start);
      Object.assign(typed, questionOf(closing.text));
    }
    if (typed.at >= since) into.typed.push(typed);
  }
  await turn();
  for (const { start, stop } of marked(bytes, CLOSING)) {
    const record = recordOf(bytes, start, stop);
    const at = timeOf(record);
    const text = at >= since ? cleanLines(closingOf(record)) : '';
    if (text !== '') into.said.set(at + ' ' + text, { at, text });
  }
  await turn();
  for (const { start, stop } of marked(bytes, SUMMARY)) {
    const record = recordOf(bytes, start, stop);
    const at = timeOf(record);
    if (record.type !== 'user' || record.isCompactSummary !== true || record.isSidechain || !(at >= since)) continue;
    const text = textOf(fieldsOf(record.message).content);
    if (into.summary === undefined || at > into.summary.at) into.summary = { at, text };
  }
  await turn();
  for (const { start, stop, after } of marked(bytes, RESULT)) {
    const next = bytes.toString('latin1', after, after + 16);
    const asked = next.startsWith(ASKED);
    if (!asked && !WROTE.some((w) => next.startsWith(w))) continue;
    const record = recordOf(bytes, start, stop);
    const at = timeOf(record);
    if (record.type !== 'user' || record.isSidechain || !(at >= since)) continue;
    if (asked) {
      into.typed.push(...pickedIn(record));
      continue;
    }
    const path = fieldsOf(record.toolUseResult).filePath;
    if (typeof path === 'string' && path.endsWith('.md')) into.pages.set(path, Math.max(at, into.pages.get(path) ?? 0));
  }
  await turn();
  commandsIn(bytes, since, home, into);
  await turn();
}

// A page counts as written by a command when its own time lies between that command and its result.
async function writtenBy(found: Reading, temporary: string[]): Promise<void> {
  await pooled([...found.named].filter(([path]) => !temporary.some((folder) => path.startsWith(folder + sep))), async ([path, runs]) => {
    const at = await stat(path).then((s) => Math.floor(s.mtimeMs), () => NaN);
    if (runs.some((run) => at >= run.from && at <= run.to)) found.pages.set(path, at);
  });
}

// A resumed session can copy its history, and a queued message is noted again when it is taken up.
function onceEach(typed: Typed[]): Typed[] {
  const once: Typed[] = [];
  for (const t of typed.sort((a, b) => b.at - a.at)) {
    const twin = once.find((o) => o.text === t.text && (t.picked
      ? o.picked === true && o.at === t.at && o.re === t.re
      : !o.picked && (o.at === t.at || (o.queued !== t.queued && o.at - t.at <= SAME_MS))));
    if (twin === undefined) once.push(t);
    else if (t.re !== undefined) twin.re ??= t.re;
  }
  return once;
}

const first100 = <T, U>(all: T[], shown: (entry: T) => U): HandoffList<U> => ({ total: all.length, items: all.slice(0, HANDOFF_ITEMS).map(shown) });

// The newest file first, and of each its last bytes, as many as are left.
async function fromTranscripts(files: string[], since: number, opts: LocalOptions): Promise<Pick<HandoffLocal, 'typed' | 'pages' | 'said' | 'notes'>> {
  const found: Reading = { typed: [], said: new Map(), pages: new Map(), named: new Map(), room: opts.shellBytes ?? SHELL_BYTES };
  let left = opts.typedBytes ?? TYPED_BYTES;
  let read = false;
  for (const file of files) {
    const bytes = await bytesOf(file, left, new Date(since).toISOString(), opts.pieceBytes ?? PIECE_BYTES).catch(() => undefined);
    if (bytes === undefined) continue;
    read = true;
    left -= bytes.length;
    await readOne(bytes, since, opts.home ?? homedir(), found);
  }
  await writtenBy(found, opts.temporary ?? TEMPORARY);
  const written: Array<[string, number]> = [];
  for (const page of [...found.pages].sort((a, b) => b[1] - a[1])) {
    if (await access(page[0]).then(() => true, () => false)) written.push(page);
  }
  const notes = found.summary === undefined ? undefined : notesOf(found.summary);
  const typed = first100(onceEach(found.typed), (t) => ({
    ...cutText(t.at, t.text), ...(t.re === undefined ? {} : { re: t.re }), ...(t.picked ? { picked: t.picked } : {}),
  }));
  return {
    ...(read ? { typed } : {}),
    pages: first100(written, ([path, at]) => ({ at, path: clean(path) })),
    said: first100([...found.said.values()].sort((a, b) => b.at - a.at), (s) => cutText(s.at, s.text, HANDOFF_SAID)),
    ...(notes === undefined ? {} : { notes }),
  };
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
  const none = { total: 0, items: [] };
  const local: HandoffLocal = { trees: [], quiet: 0, unread: [], files: none, pages: none, said: none };
  // The files of a session of another computer are there, not here.
  if (session && !session.here) return local;
  // Git first: Linux starts a program the slower, the more memory this one holds. A folder that is gone has no repositories.
  const stand = folder === null ? undefined : await standing(folder, result, opts).catch(() => undefined);
  // Also when the newest run has no folder.
  const read = await fromTranscripts(session?.transcripts ?? [], result.since, opts);
  Object.assign(local, read, stand && { trees: stand.trees, quiet: stand.quiet, unread: stand.unread });
  local.files = await existing(result.files, folder, stand?.dirs ?? [], opts);
  return local;
}
