// Uploads the checkpoints of the picked repositories that hold nothing that looks like a key or one of the owner's words.
// Whatever is unclear holds back. A value is only ever in memory: not in an argument, a log or a file.
import { spawn } from 'node:child_process';
import { isUtf8 } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import { rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkpointRemoteOf, readEntire } from './entire.js';
import type { Picked } from './entire.js';
import { changeState, readState } from './entire-record.js';
import type { Upload } from './entire-record.js';
import { placeOf, wordsOf } from './entire-setup.js';
import { block, readObject, replaceFile } from './jsonfile.js';
import { findTool, runTool } from './models.js';
import type { ToolOptions } from './models.js';
import { KEYS } from './secrets.js';

export interface UploadOptions extends ToolOptions {
  now?: number;
  // After a session-end: nothing may come later, so the ten minutes do not count.
  ended?: boolean;
  limitMs?: number;
  maxBytes?: number;
}
export interface Finding { kind: string; value?: string }
export interface Held { repo: string; checkpoint: string; kind: string; start: string; length: number; hash: string }

const TOTAL_MS = 120_000;
const CALL_MS = 20_000;
const HELD_MS = 600_000;
const EVERY_MS = 600_000;
const LOCK_MS = 180_000;
const MAX_BYTES = 256 * 1024 * 1024;
// Held checkpoints stay in the list, about 500 bytes each. Over the limit nothing of the repository would ever go out.
const LIST_BYTES = 16 * 1024 * 1024;

// Its message is one of murmur's own, fit for the state: never a word of what was read.
class Hold extends Error {}
class TimeOver extends Hold {
  constructor() {
    super('the time was over, it goes on next time');
  }
}

const ELSEWHERE = 'Entire would send to another place than the one picked';
const CHANGED = 'the setup or your words changed meanwhile, it looks again later';
const YOUR_WORD = 'one of your words';
const UNREADABLE = 'something that cannot be read';
// Every block is a value of its own: the pattern of secrets.ts runs to the end and would hide a second key behind the first.
const BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g;
const ADDRESS = 'a password in an address';
const SHAPES: Array<[string, RegExp]> = [
  ['a private key', BLOCK], ['a key of OpenAI, Anthropic, Stripe or similar', KEYS[1]!], ['a key of GitHub, AWS, Slack or Google', KEYS[2]!],
  ['a token of GitLab, npm or similar', KEYS[3]!],
  ['a token of a Telegram bot', KEYS[4]!], ['a web token', KEYS[5]!], [ADDRESS, KEYS[11]!],
];
// An id of Claude's opens nothing.
const ID = /^(toolu|srvtoolu|msg|req)_[A-Za-z0-9]{16,}$/;
// Random letters: by chance a short word stands in nearly every picture, signature and id, and a word can never be passed.
const RANDOM = /^(?:data|base64|signature): [A-Za-z0-9+/]{40,}={0,2}$/;
const RANDOM_JSON = /"(?:data|base64|signature)":\s*"[A-Za-z0-9+/]{40,}={0,2}"|"(?:toolu|srvtoolu|msg|req)_[A-Za-z0-9]{16,}"/g;

type Fields = Record<string, unknown>;
const fieldsOf = (v: unknown): Fields => (typeof v === 'object' && v !== null ? (v as Fields) : {});
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

function wordPatterns(env: NodeJS.ProcessEnv): RegExp[] {
  const words = wordsOf({ env });
  if (words === null) throw new Hold('your words in Entire\'s settings cannot be read');
  return words.map((word) => new RegExp(word.normalize('NFC').replace(/[\\.*+?^${}()|[\]]/g, '\\$&'), 'iu'));
}

// --- Git, read only ---

// What it prints, piece by piece. Ended when the time is over.
async function* output(env: NodeJS.ProcessEnv, dir: string, args: string[], until: number, input = ''): AsyncGenerator<Buffer> {
  const left = until - Date.now();
  if (left <= 0) throw new TimeOver();
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_COMMON_DIR: _common, GIT_INDEX_FILE: _index, GIT_OBJECT_DIRECTORY: _objects, ...own } = env;
  const child = spawn('git', ['--no-pager', '-C', dir, ...args], {
    // No replaced or grafted objects: a push sends the real ones. No fetch either.
    env: { ...own, GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: '/dev/null', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let over = false;
  const timer = setTimeout(() => {
    over = true;
    child.kill('SIGKILL');
    child.stdout.destroy();
  }, left);
  const ended = new Promise<number | null>((done, fail) => {
    child.once('error', fail);
    child.once('close', done);
  });
  // A git that is not there, or ends before it has read: the exit code says it.
  const nothing = (): void => {};
  ended.catch(nothing);
  child.stdin.on('error', nothing);
  child.stdin.end(input);
  try {
    yield* child.stdout as AsyncIterable<Buffer>;
    if ((await ended) !== 0) throw new Hold('git ' + args[0] + ' failed');
  } catch (e) {
    throw over ? new TimeOver() : e;
  } finally {
    clearTimeout(timer);
    child.kill('SIGKILL');
  }
}

async function lines(env: NodeJS.ProcessEnv, dir: string, args: string[], until: number, separator = '\n'): Promise<string[]> {
  const parts: Buffer[] = [];
  for await (const part of output(env, dir, args, until)) parts.push(part);
  return Buffer.concat(parts).toString().split(separator).filter(Boolean);
}

// One object after the other from one process. No content for one over the limit, which is not kept in memory either.
async function* objects(env: NodeJS.ProcessEnv, dir: string, ids: string[], until: number, max: number): AsyncGenerator<{ type: string; content: Buffer | null }> {
  let parts: Buffer[] = [];
  let have = 0;
  let skip = 0;
  let head: { type: string; size: number } | null = null;
  let given = 0;
  // Git answers an empty line with "missing".
  if (ids.length === 0) return;
  for await (let chunk of output(env, dir, ['cat-file', '--batch'], until, ids.join('\n') + '\n')) {
    const dropped = Math.min(skip, chunk.length);
    skip -= dropped;
    chunk = chunk.subarray(dropped);
    parts.push(chunk);
    have += chunk.length;
    while (head === null || have > head.size) {
      const buffer = Buffer.concat(parts, have);
      if (head === null) {
        const end = buffer.indexOf(10);
        parts = [buffer];
        if (end < 0) break;
        const found = /^[0-9a-f]+ (\w+) (\d+)$/.exec(buffer.toString('latin1', 0, end));
        if (found === null) throw new Hold('a part of a checkpoint is missing');
        const size = Number(found[2]);
        let rest = buffer.subarray(end + 1);
        if (size > max) {
          given += 1;
          yield { type: found[1]!, content: null };
          skip = Math.max(0, size + 1 - rest.length);
          rest = rest.subarray(size + 1);
        } else {
          head = { type: found[1]!, size };
        }
        parts = [rest];
        have = rest.length;
      } else {
        given += 1;
        yield { type: head.type, content: buffer.subarray(0, head.size) };
        parts = [buffer.subarray(head.size + 1)];
        have = parts[0]!.length;
        head = null;
      }
    }
  }
  if (given !== ids.length) throw new Hold('git did not give all it was asked for');
}

// --- the look ---

// Every string, decoded, with its field's name in front: the name can be what gives a key away.
function* strings(node: unknown, name?: string): Generator<string> {
  if (typeof node === 'string') {
    if (!ID.test(node)) yield name === undefined ? node : name + ': ' + node;
    else if (name !== undefined) yield name;
    return;
  }
  if (name !== undefined) yield name;
  if (typeof node !== 'object' || node === null) return;
  for (const [key, value] of Object.entries(node)) yield* strings(value, Array.isArray(node) || ID.test(key) ? undefined : key);
}

// The signature of a content block of Claude's own message is left out.
function unsigned(line: unknown): unknown {
  const content = fieldsOf(fieldsOf(line).message).content;
  if (Array.isArray(content)) for (const part of content) delete fieldsOf(part).signature;
  return line;
}

type Form = 'jsonl' | 'json' | 'text';
const formOf = (name: string): Form => (/\.jsonl(\.\d+)?$/.test(name) ? 'jsonl' : name.endsWith('.json') ? 'json' : 'text');

function findingsIn(content: Buffer | null, form: Form, words: RegExp[]): Finding[] {
  if (content === null) return [{ kind: 'an object that is too large' }];
  if (content.includes(0) || !isUtf8(content)) return [{ kind: 'a file that is not text' }];
  const found: Finding[] = [];
  // An accent can be a sign of its own, as macOS writes file names.
  const word = (text: string): void => {
    const joined = text.normalize('NFC');
    if (words.some((w) => w.test(joined))) found.push({ kind: YOUR_WORD });
  };
  const shapes = (text: string): void => {
    for (const [kind, shape] of SHAPES) {
      for (const match of text.matchAll(shape)) {
        if (kind !== ADDRESS) found.push({ kind, value: match[0] });
        // With its name, or every common word would count as published. Asterisks are no password.
        else if (!/^\*+$/.test(match[0].slice(match[1]!.length))) found.push({ kind, value: match[0] + '@' });
      }
    }
  };
  // False for what is no JSON.
  const decoded = (text: string): boolean => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return false;
    }
    for (const each of strings(form === 'jsonl' ? unsigned(parsed) : parsed)) {
      shapes(each);
      if (!RANDOM.test(each)) word(each);
    }
    return true;
  };
  if (form !== 'jsonl') {
    const whole = content.toString();
    shapes(whole);
    word(whole);
    if (form === 'json') decoded(whole);
    return found;
  }
  // Line by line out of the bytes: a large transcript as one text takes most of the memory.
  for (let from = 0, end = 0; from < content.length; from = end + 1) {
    end = content.indexOf(10, from);
    if (end < 0) end = content.length;
    const line = content.toString('utf8', from, end);
    if (!decoded(line)) shapes(line);
    // Also as it stands: a number, or a value the decoding leaves out, goes out too.
    word(line.replace(RANDOM_JSON, '""'));
  }
  return found;
}

const unique = (all: Finding[]): Finding[] => [...new Map(all.map((f) => [f.kind + '\0' + (f.value ?? ''), f])).values()];

interface LookOptions extends ToolOptions {
  until?: number;
  maxBytes?: number;
  words?: RegExp[];
  // Objects found clean before, and where the newly found ones go.
  clean?: Set<string>;
  onClean?: (key: string) => void;
}

// What one checkpoint holds: every file of every version of it, their names, and the messages of these commits.
export async function look(dir: string, commit: string, opts: LookOptions = {}): Promise<Finding[]> {
  const env = opts.env ?? process.env;
  const until = opts.until ?? Date.now() + HELD_MS;
  const words = opts.words ?? wordPatterns(env);
  const versions = await lines(env, dir, ['rev-list', commit, '--'], until);
  if (versions.length === 0) throw new Hold('git did not give all it was asked for');
  const found: Finding[] = [];
  const names = new Set<string>();
  const wanted = new Map<string, { id: string; form: Form }>();
  const want = (id: string, form: Form): void => {
    const key = id + { jsonl: 'j', json: 'o', text: '' }[form];
    if (!opts.clean?.has(key)) wanted.set(key, { id, form });
  };
  for (const version of versions) {
    want(version, 'text');
    for (const entry of await lines(env, dir, ['ls-tree', '-r', '-z', version], until, '\0')) {
      const [, type, id, name] = /^\d+ (\w+) ([0-9a-f]+)\t([\s\S]*)$/.exec(entry)!;
      // Entire names folders after ids.
      names.add(name!.split('/').filter((part) => !ID.test(part)).join('/'));
      if (type === 'blob') want(id!, formOf(name!));
      else found.push({ kind: 'something that is not a file' });
    }
  }
  const listed = [...names].join('\n');
  // What is not UTF-8 was replaced on the way here, so nobody looked through it.
  if (listed.includes('\uFFFD')) found.push({ kind: 'a file that is not text' });
  found.push(...findingsIn(Buffer.from(listed), 'text', words));
  const asked = [...wanted];
  let at = 0;
  for await (const { type, content } of objects(env, dir, asked.map(([, w]) => w.id), until, opts.maxBytes ?? MAX_BYTES)) {
    const [key, { form }] = asked[at++]!;
    // Of a commit only the message: the author's name is often one of the owner's words. No blank line leaves it whole.
    const read = type === 'commit' && content !== null ? content.subarray(content.indexOf('\n\n') + 1) : content;
    const here = findingsIn(read, form, words);
    if (here.length === 0) opts.onClean?.(key);
    else found.push(...here);
  }
  return unique(found);
}

// A checkpoint that cannot be read holds only itself. Without a value, so it can never be passed.
async function findingsOf(dir: string, commit: string, opts: LookOptions): Promise<Finding[]> {
  try {
    return await look(dir, commit, opts);
  } catch (e) {
    if (e instanceof TimeOver) throw e;
    return [{ kind: UNREADABLE }];
  }
}

// --- what is out already, and what the owner passed ---

// The values that stand in a text file of any commit of the origin's default branch.
async function published(env: NodeJS.ProcessEnv, dir: string, values: string[], until: number): Promise<Set<string>> {
  const out = new Set<string>();
  if (values.length === 0) return out;
  const head = await lines(env, dir, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'], until).catch(() => []);
  for (const branch of [...head, 'refs/remotes/origin/main', 'refs/remotes/origin/master']) {
    let ids: string[];
    try {
      ids = (await lines(env, dir, ['rev-list', '--objects', branch, '--'], until)).flatMap((line) => (line.indexOf(' ') > 0 ? [line.slice(0, line.indexOf(' '))] : []));
    } catch {
      continue;
    }
    const left = new Map(values.map((value) => [value, Buffer.from(value)]));
    for await (const { type, content } of objects(env, dir, ids, until, MAX_BYTES)) {
      if (type !== 'blob' || content === null || content.includes(0)) continue;
      for (const [value, bytes] of left) {
        if (!content.includes(bytes)) continue;
        out.add(value);
        left.delete(value);
      }
      if (left.size === 0) break;
    }
    break;
  }
  return out;
}

const passedFile = (home: string): string => join(home, 'entire-passed.json');

function changePassed(home: string, add: string[]): { salt: string; hashes: string[] } {
  return replaceFile(home, passedFile(home), block, () => {
    const read = readObject(passedFile(home)) ?? {};
    const now = {
      salt: typeof read.salt === 'string' ? read.salt : randomBytes(16).toString('hex'),
      hashes: [...new Set([...(Array.isArray(read.hashes) ? read.hashes as string[] : []), ...add])],
    };
    return [now, now];
  });
}

export function pass(home: string, hash: string): void {
  if (/^[0-9a-f]{64}$/.test(hash)) changePassed(home, [hash]);
}

// The values of these findings that neither are out already nor were passed. A word can be neither.
async function judge(home: string, env: NodeJS.ProcessEnv, dir: string, all: Finding[], until: number): Promise<{ open: (f: Finding) => boolean; hash: (value: string) => string }> {
  const { salt, hashes } = changePassed(home, []);
  const hash = (value: string): string => sha(salt + value);
  const passed = new Set(hashes);
  // A search that fails finds nothing published, which holds more.
  const out = await published(env, dir, [...new Set(all.flatMap((f) => (f.value === undefined ? [] : [f.value])))], until).catch(() => new Set<string>());
  return { hash, open: (f) => f.value === undefined || !(out.has(f.value) || passed.has(hash(f.value))) };
}

// --- Entire ---

async function entire(dir: string, args: string[], limitMs: number, opts: ToolOptions, maxBytes?: number): Promise<{ out: string; code: number | null }> {
  const tool = findTool('entire', opts);
  if (tool === null) throw new Hold('Entire was not found');
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_COMMON_DIR: _common, GIT_INDEX_FILE: _index, ...env } = tool.env;
  return runTool(tool.file, args, { cwd: dir, env: { ...env, ENTIRE_NO_AUTO_UPDATE: '1' }, limitMs, ...(maxBytes === undefined ? {} : { maxBytes }) })
    .catch(() => { throw new Hold('Entire did not answer'); });
}

function answerOf(out: string): Fields {
  try {
    return fieldsOf(JSON.parse(out));
  } catch {
    throw new Hold('Entire gave an answer that cannot be read');
  }
}

interface Waiting { id: string; commit: string }

async function outgoing(dir: string, until: number, opts: ToolOptions): Promise<{ answer: Fields; waiting: Waiting[] }> {
  const run = await entire(dir, ['checkpoint', 'list', '--outgoing', '--json'], Math.min(CALL_MS, until - Date.now()), opts, LIST_BYTES);
  if (run.code !== 0) throw new Hold('Entire could not list what waits');
  const answer = answerOf(run.out);
  if (!Array.isArray(answer.checkpoints)) throw new Hold('Entire gave an answer that cannot be read');
  const waiting = answer.checkpoints.map((c) => {
    const { checkpoint_id: id, commit } = fieldsOf(c);
    // Both go into the arguments of a process.
    if (typeof id !== 'string' || !/^[0-9A-Za-z]{12,40}$/.test(id) || typeof commit !== 'string' || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) {
      throw new Hold('Entire gave an answer that cannot be read');
    }
    return { id, commit };
  });
  return { answer, waiting };
}

// Where Entire would send to at this moment. Local only, so it can be asked directly before the push.
async function target(repo: Picked, answer: Fields, until: number, opts: ToolOptions): Promise<string[]> {
  const env = opts.env ?? process.env;
  if (answer.checkpoint_push_disabled === true) throw new Hold('Entire says the upload is off here');
  const to = answer.checkpoint_sync_remote;
  if (repo.place === 'private') {
    // The list names no host, so the settings must name the picked one too.
    if (repo.remote === undefined || to !== repo.remote.slice(repo.remote.indexOf(':') + 1) || checkpointRemoteOf(repo.dir) !== repo.remote) throw new Hold(ELSEWHERE);
    return [repo.remote];
  }
  if (to !== 'origin' || answer.checkpoint_sync_remote_source === 'dedicated' || checkpointRemoteOf(repo.dir) !== null) throw new Hold(ELSEWHERE);
  const addresses = await lines(env, repo.dir, ['remote', 'get-url', '--push', '--all', 'origin'], until);
  if (addresses.length === 0) throw new Hold('there is no origin to push to');
  return addresses;
}

// Nobody else can read any of them, asked now.
async function checkPrivate(addresses: string[], until: number, opts: ToolOptions): Promise<void> {
  for (const address of addresses) {
    const place = await placeOf(address, { ...opts, until });
    if (place !== 'private') throw new Hold('the place is not known to be private (' + place + ')');
  }
}

// --- the upload ---

const cleanFile = (home: string): string => join(home, 'entire-clean.json');

// By repository and checkpoint, the objects found clean under these rules and words. Anything else starts from nothing.
function readClean(home: string, rules: string): Record<string, Record<string, string[]>> {
  try {
    const read = readObject(cleanFile(home));
    return read?.rules === rules ? (read.repos as Record<string, Record<string, string[]>>) : {};
  } catch {
    return {};
  }
}

const writeClean = (home: string, rules: string, repos: Record<string, Record<string, string[]>>): void => {
  replaceFile(home, cleanFile(home), block, () => [{ rules, repos }, null]);
};

async function uploadOne(home: string, repo: Picked, said: Upload, until: number, reserve: number, opts: UploadOptions): Promise<void> {
  const env = opts.env ?? process.env;
  const { answer, waiting } = await outgoing(repo.dir, until, opts);
  said.waiting = said.held = waiting.length;
  const addresses = await target(repo, answer, until, opts);
  await checkPrivate(addresses, until, opts);
  const words = wordPatterns(env);
  const rules = sha(changePassed(home, []).salt + JSON.stringify([2, SHAPES.map(([, s]) => s.source), ID.source, words.map((w) => w.source)]));
  const cache = readClean(home, rules);
  // Checkpoints that no longer wait are forgotten.
  const mine = Object.fromEntries(waiting.flatMap(({ id }) => (cache[repo.shared]?.[id] ? [[id, cache[repo.shared]![id]!]] : [])));
  cache[repo.shared] = mine;
  const clean = new Set(Object.values(mine).flat());
  const looked: Array<Waiting & { found: Finding[] }> = [];
  try {
    for (const checkpoint of waiting) {
      const fresh: string[] = [];
      try {
        const found = await findingsOf(repo.dir, checkpoint.commit, {
          env, words, clean, until: until - reserve, onClean: (key) => fresh.push(key), ...(opts.maxBytes === undefined ? {} : { maxBytes: opts.maxBytes }),
        });
        looked.push({ ...checkpoint, found });
      } finally {
        // Saved as it goes, so a long first look goes on next time.
        mine[checkpoint.id] = [...(mine[checkpoint.id] ?? []), ...fresh];
        for (const key of fresh) clean.add(key);
        writeClean(home, rules, cache);
      }
    }
  } catch (e) {
    // What was looked through to the end can still go.
    if (!(e instanceof TimeOver)) throw e;
    said.why = e.message;
  }
  const { open } = await judge(home, env, repo.dir, looked.flatMap((c) => c.found), until - reserve / 2);
  const held = looked.map((c) => c.found.filter(open)).filter((found) => found.length > 0);
  said.kinds = [...new Set(held.flat().map((f) => f.kind))];
  // What was looked at, and nothing newer.
  const named = looked.filter((c) => !c.found.some(open)).map((c) => c.id + '@' + c.commit);
  if (named.length > 0) {
    // The look takes long, and the place can have changed since. The local question is the last thing before the push.
    await checkPrivate(addresses, until, opts);
    const { answer: last } = await outgoing(repo.dir, until, opts);
    if (JSON.stringify(await target(repo, last, until, opts)) !== JSON.stringify(addresses)) throw new Hold(ELSEWHERE);
    // Nothing that takes time may come between this and the push: it is what the owner wants now.
    const pick = uploading(home).find((r) => r.shared === repo.shared);
    if (pick?.place !== repo.place || pick.remote !== repo.remote || String(wordPatterns(env)) !== String(words)) throw new Hold(CHANGED);
  }
  said.held = held.length;
  if (named.length === 0) return;
  const run = await entire(repo.dir, ['checkpoint', 'push', ...named, '--json'], until - Date.now(), opts);
  const { results } = answerOf(run.out);
  if (!Array.isArray(results)) throw new Hold('the upload gave an answer that cannot be read');
  for (const result of results) {
    const { status } = fieldsOf(result);
    if (status === 'uploaded' || status === 'changed') said[status] += 1;
  }
  said.failed = named.length - said.uploaded - said.changed;
}

// One upload at a time. A lock that is old was left by one that died.
function take(lock: string, now: number): boolean {
  const make = (): boolean => {
    try {
      writeFileSync(lock, '', { flag: 'wx', mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  };
  if (make()) return true;
  if (now - statSync(lock).mtimeMs <= LOCK_MS) return false;
  rmSync(lock, { force: true });
  return make();
}

const uploading = (home: string): Picked[] => {
  const file = readEntire(home);
  return file.mode === 'record' ? file.repos.filter((r) => r.place === 'private' || r.place === 'code') : [];
};

export async function upload(home: string, opts: UploadOptions = {}): Promise<void> {
  const repos = uploading(home);
  const now = opts.now ?? Date.now();
  const lock = join(home, 'entire-upload.lock');
  if (repos.length === 0 || !take(lock, now)) return;
  try {
    const limit = opts.limitMs ?? TOTAL_MS;
    const until = Date.now() + limit;
    // Kept back from the look, so that what it found clean can still be sent.
    const reserve = Math.min(CALL_MS, limit / 4);
    for (const repo of repos) {
      const last = readState(home).uploads[repo.shared]?.at;
      if ((!opts.ended && last !== undefined && now - last < EVERY_MS) || Date.now() >= until) continue;
      const said: Upload = { at: now, waiting: 0, held: 0, kinds: [], uploaded: 0, changed: 0, failed: 0 };
      try {
        await uploadOne(home, repo, said, until, reserve, opts);
      } catch (e) {
        // Another error could quote what was read.
        said.why = e instanceof Hold ? e.message : 'it could not be read';
      }
      changeState(home, (state) => { state.uploads[repo.shared] = said; });
    }
  } finally {
    rmSync(lock, { force: true });
  }
}

// What is held back, each value once for a repository. For the owner's terminal only: it holds the first characters.
export async function held(home: string, opts: UploadOptions = {}): Promise<Held[]> {
  const env = opts.env ?? process.env;
  const all: Held[] = [];
  for (const repo of uploading(home)) {
    const none = (kind: string, checkpoint = ''): Held => ({ repo: repo.name, checkpoint, kind, start: '', length: 0, hash: '' });
    try {
      const until = Date.now() + (opts.limitMs ?? HELD_MS);
      const words = wordPatterns(env);
      const found: Array<Finding & { checkpoint: string }> = [];
      for (const { id, commit } of (await outgoing(repo.dir, until, opts)).waiting) {
        found.push(...(await findingsOf(repo.dir, commit, { env, words, until, ...(opts.maxBytes === undefined ? {} : { maxBytes: opts.maxBytes }) })).map((f) => ({ ...f, checkpoint: id })));
      }
      const { open, hash } = await judge(home, env, repo.dir, found, until);
      const seen = new Set<string>();
      for (const f of found.filter(open)) {
        const item = f.value === undefined
          ? none(f.kind, f.checkpoint)
          : { repo: repo.name, checkpoint: f.checkpoint, kind: f.kind, start: f.value.slice(0, 4), length: f.value.length, hash: hash(f.value) };
        const key = item.hash || item.kind + item.checkpoint;
        if (!seen.has(key)) all.push(item);
        seen.add(key);
      }
    } catch (e) {
      all.push(none('not looked at: ' + (e instanceof Hold ? e.message : 'it could not be read')));
    }
  }
  return all;
}
