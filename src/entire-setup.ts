// Sets a repository up for Entire and takes it back. Every write is noted in the journal (`changes` in entire.json) before it is made.
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { inspect, readEntire, writeEntire } from './entire.js';
import type { FoundRepo } from './entire.js';
import { readObject } from './jsonfile.js';
import { findTool, runTool } from './models.js';
import type { ToolOptions } from './models.js';
import { git } from './work.js';

export interface Change { repo: string | null; file: string; had: string | null; mode?: number; link?: string; left: string | null }
interface Kept { why: string; lines?: string[] }
interface State { had: string | null; mode?: number; link?: string; dir?: true }
type Fields = Record<string, unknown>;

const LIMIT_MS = 20_000;
const HOOKS = ['commit-msg', 'post-commit', 'post-rewrite', 'pre-push', 'prepare-commit-msg'];
const PRE = '.pre-entire';
const OURS = /^murmur-\d+$/;
// As the trials of Entire 0.14.1 used it. No filter for keys: Entire ignores it in this file.
const SETTINGS = {
  enabled: true,
  telemetry: false,
  checkpoints: { primary: { type: 'git-refs' } },
  redaction: { pii: { enabled: true, email: true, phone: false, address: false } },
};
// What murmur's own writes set in Entire's settings of a repository.
const KEYS = [['enabled'], ['telemetry'], ['checkpoints'], ['redaction', 'pii'], ['strategy_options', 'checkpoint_remote'], ['strategy_options', 'push_sessions']];

const fieldsOf = (v: unknown): Fields => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Fields) : {});
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const textOf = (base64: string | null): string => Buffer.from(base64 ?? '', 'base64').toString();
const homeOf = (opts: ToolOptions): string => (opts.env ?? process.env).HOME ?? homedir();
const whyOf = (e: unknown): string => (e as Error).message;

const isHook = (name: string): boolean => HOOKS.includes(name.endsWith(PRE) ? name.slice(0, -PRE.length) : name);

function linkOf(file: string): { link?: string } {
  try {
    return { link: readlinkSync(file) };
  } catch {
    return {};
  }
}

function stateOf(file: string): State {
  const link = linkOf(file);
  // Entire moves the link of a hook away as it is, so the script behind it is nobody's business here.
  const stat = link.link !== undefined && isHook(basename(file)) ? undefined : statSync(file, { throwIfNoEntry: false });
  if (stat === undefined) return { had: null, ...link };
  if (stat.isDirectory()) return { had: null, dir: true };
  return { had: readFileSync(file, 'base64'), mode: stat.mode & 0o777, ...link };
}

const gone = (s: State): boolean => s.had === null && s.link === undefined;
const leftOf = (s: State): string | null => (s.dir ? 'dir' : gone(s) ? null : createHash('sha256').update((s.link ?? '') + '\n' + (s.had ?? '')).digest('hex'));
const alike = (a: State, b: State): boolean => a.had === b.had && a.link === b.link;
const same = (a: State, b: State): boolean => !b.dir && alike(a, b) && a.mode === b.mode;
const entryOf = (repo: string | null, file: string, state: State): Change => ({ repo, file, ...state, left: null });

function put(file: string, { had, mode, link }: State): void {
  // A link comes back as one. What it stands for was written only if the link is still there.
  if (link !== undefined && linkOf(file).link !== link) {
    rmSync(file, { force: true });
    symlinkSync(link, file);
    return;
  }
  if (had === null) {
    rmSync(link === undefined ? file : realpathSync(file), { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(had, 'base64'));
  chmodSync(file, mode!);
}

const asJson = (data: unknown): string => JSON.stringify(data, null, 2) + '\n';

function writeJson(file: string, data: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, asJson(data));
}

const changes = (home: string, change: (all: Change[]) => Change[]): void => {
  writeEntire(home, (now) => ({ ...now, changes: change(now.changes) }));
};

// Notes what stands in these places, runs the step, and keeps the entries of the places it changed.
export async function journaled(home: string, repo: string, files: string[], run: () => unknown): Promise<void> {
  const noted = files.flatMap((file) => {
    const state = stateOf(file);
    return state.dir ? [] : [entryOf(repo, file, state)];
  });
  changes(home, (all) => [...all, ...noted]);
  const mine = new Set(noted.map((c) => JSON.stringify(c)));
  try {
    await run();
  } finally {
    changes(home, (all) => all.flatMap((c) => {
      if (!mine.has(JSON.stringify(c))) return [c];
      const state = stateOf(c.file);
      return same(c, state) ? [] : [{ ...c, left: leftOf(state) }];
    }));
  }
}

async function entire(dir: string, args: string[], opts: ToolOptions): Promise<void> {
  // Its callers have seen it there.
  const tool = findTool('entire', opts)!;
  const name = 'entire ' + args.join(' ');
  const run = await runTool(tool.file, args, { cwd: dir, env: { ...tool.env, ENTIRE_NO_AUTO_UPDATE: '1' }, limitMs: LIMIT_MS })
    .catch((e: unknown) => { throw new Error(name + ' ' + whyOf(e)); });
  if (run.code !== 0) throw new Error(name + ' failed: ' + (run.err.trim().split('\n')[0] || 'exit ' + String(run.code)));
}

// host and path of a Git address. Nothing for a folder on this computer.
function addressOf(url: string): { host: string; path: string } | null {
  const short = /^(github|gitlab):([^/\s][^\s]*\/[^\s]+)$/.exec(url);
  if (short) return { host: short[1] + '.com', path: short[2]! };
  const found = /^(?:https?|ssh|git):\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(url) ?? /^(?:[^/@:]+@)?([^/:\s]{2,}):(?!\/\/)(.+)$/.exec(url);
  return found ? { host: found[1]!, path: found[2]! } : null;
}

export async function placeOf(url: string, opts: ToolOptions & { until?: number } = {}): Promise<'public' | 'private' | 'unknown'> {
  const address = addressOf(url);
  if (address === null || url.startsWith('-')) return 'unknown';
  const https = 'https://' + address.host + '/' + address.path;
  const env = opts.env ?? process.env;
  const empty = mkdtempSync(join(tmpdir(), 'murmur-stranger-'));
  const look = async (from: string, own: NodeJS.ProcessEnv, args: string[] = []): Promise<{ code: number | null; err: string }> =>
    // HEAD alone: each checkpoint is a ref, and the list of all is soon over the limit of runTool.
    runTool('git', [...args, 'ls-remote', '--', from, 'HEAD'], { cwd: empty, env: { ...own, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }, limitMs: Math.max(1, Math.min(LIMIT_MS, (opts.until ?? Infinity) - Date.now())) })
      .catch(() => ({ code: null, err: '' }));
  try {
    // Nothing of the caller's: an inherited askpass or a netrc could log in.
    const stranger = { PATH: env.PATH, HOME: empty, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_ALLOW_PROTOCOL: 'https' };
    const first = await look(https, stranger, ['-c', 'credential.helper=']);
    if (first.code === 0) return 'public';
    if (!/could not read Username|Authentication failed/.test(first.err)) return 'unknown';
    // A repository that is not there says the same, so the owner's own login must find it.
    const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_COMMON_DIR: _common, ...own } = env;
    const ways = /^(github|gitlab):/.test(url) ? [https, 'git@' + address.host + ':' + address.path] : [url.replace(/^(https?:\/\/)[^/@]*@/, '$1')];
    for (const way of ways) {
      if ((await look(way, own)).code === 0) return 'private';
    }
    return 'unknown';
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
}

type Choice = { place: 'here' | 'private' | 'code'; remote?: string; whole?: boolean };

async function refused(now: FoundRepo, choice: Choice, ownHooks: boolean, opts: ToolOptions): Promise<string | null> {
  if (now.settings !== null) return 'Entire is already set up there: only "as-is" can be picked';
  if (!ownHooks && (!now.hooked || choice.whole)) {
    return 'Git takes its hooks from ' + now.hooksDir + ', and murmur writes nothing there. To add Entire yourself, run in ' + now.dir + ': entire configure --force';
  }
  if (choice.place === 'here') return null;
  const addresses = choice.place === 'private'
    ? [/^(github|gitlab):[^/\s]+\/\S+$/.test(choice.remote ?? '') ? choice.remote! : '']
    : (await git(now.dir, ['remote', 'get-url', '--push', '--all', 'origin'], opts).catch(() => '')).split('\n').filter(Boolean);
  if (addresses.length === 0) return 'there is no origin to push to';
  for (const address of addresses) {
    const place = await placeOf(address, opts);
    if (place !== 'private') return (choice.place === 'code' ? 'a push address of origin' : 'the repository picked for the checkpoints') + ' is not known to be private (' + place + ')';
  }
  return null;
}

export async function setUp(home: string, repo: FoundRepo, choice: Choice, opts: ToolOptions = {}): Promise<{ reason: string } | null> {
  const found = await inspect([repo.dir], opts);
  if (!found.recentEnough) return { reason: 'Entire 0.14.1 or newer is needed, found: ' + (found.version ?? 'none') };
  const now = found.repos.find((r) => r.shared === repo.shared);
  if (now === undefined) return { reason: 'there is no repository at ' + repo.dir };
  const { dir, shared } = now;
  const hooks = join(shared, 'hooks');
  const ownHooks = now.hooksDir === hooks;
  const no = await refused(now, choice, ownHooks, opts);
  if (no !== null) return { reason: no };

  const folder = join(dir, '.entire');
  const local = join(folder, 'settings.local.json');
  const committed = join(folder, 'settings.json');
  const exclude = join(shared, 'info', 'exclude');
  const policy = join(shared, 'entire', 'checkpoint-push-policy');
  // All a step can touch. A folder stands before its files and a .pre-entire before its hook: taking back goes from the end.
  const files = [exclude, folder, local, committed, join(folder, '.gitignore'), join(dir, '.gitignore'), join(dir, '.claude'), join(dir, '.claude', 'settings.json'),
    dirname(policy), policy, policy + '.lock', ...(ownHooks ? HOOKS.flatMap((h) => [join(hooks, h + PRE), join(hooks, h)]) : [])];

  const ignore = async (): Promise<void> => {
    if (await git(dir, ['check-ignore', '-q', '.entire/x'], opts).then(() => true, () => false)) return;
    const before = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
    mkdirSync(dirname(exclude), { recursive: true });
    writeFileSync(exclude, before + (before === '' || before.endsWith('\n') ? '' : '\n') + '.entire/\n');
  };
  const [provider, there] = choice.place === 'private' ? choice.remote!.split(/:(.*)/) : [];
  // push_sessions for the whole project: true stands here before Entire writes the committed file, or the owner's own upload would be off.
  const strategy = { ...(provider === undefined ? {} : { checkpoint_remote: { provider, repo: there } }), ...(choice.whole ? { push_sessions: true } : {}) };
  const settings = (): void => writeJson(local, { ...SETTINGS, ...(Object.keys(strategy).length === 0 ? {} : { strategy_options: strategy }) });
  // Without this a colleague's plain git push sends their conversations to the code repository.
  const pushesNothing = (): void => {
    const data = fieldsOf(readObject(committed));
    writeJson(committed, { ...data, strategy_options: { ...fieldsOf(data.strategy_options), push_sessions: false } });
  };
  const steps: Array<() => unknown> = [
    ...(choice.whole ? [] : [ignore]),
    settings,
    () => entire(dir, ['configure', '--checkpoint-push-policy', 'manual'], opts),
    ...(choice.whole
      ? [() => entire(dir, ['enable', '--project', '--agent', 'claude-code', '--telemetry=false'], opts), pushesNothing]
      : ownHooks ? [() => entire(dir, ['configure', '--force'], opts)] : []),
  ];
  try {
    for (const step of steps) await journaled(home, shared, files, step);
    const after = (await inspect([dir], opts)).repos[0];
    const pushes = (file: string): unknown => fieldsOf(readObject(file)?.strategy_options).push_sessions;
    if (after?.hooked !== true || after.upload !== 'manual' || (choice.whole && (pushes(committed) !== false || pushes(local) !== true))) {
      throw new Error('Entire did not take the setup: its Git hooks, the manual upload or the push settings are not as they should be');
    }
    return null;
  } catch (e) {
    const left = await takeBack(home, shared);
    return { reason: whyOf(e) + (left.length === 0 ? '' : '; not put back: ' + left.map((l) => l.file).join(', ')) };
  }
}

const escaped = (word: string): string => '(?i)' + word.replace(/[\\.+*?()|[\]{}^$]/g, '\\$&');
const redactions = (data: Fields): Fields => fieldsOf(fieldsOf(fieldsOf(data.user_redaction).all).custom_redactions);

function withWords(data: Fields, words: string[]): Fields {
  const user = fieldsOf(data.user_redaction);
  const all = fieldsOf(user.all);
  const custom = Object.fromEntries(Object.entries(redactions(data)).filter(([name]) => !OURS.test(name)));
  words.forEach((word, i) => { custom['murmur-' + String(i + 1)] = escaped(word); });
  return { ...data, user_redaction: { ...user, all: { ...all, custom_redactions: custom } } };
}

// The owner's words as they were given. Null when Entire's settings hold them in a form murmur did not write.
export function wordsOf(opts: ToolOptions = {}): string[] | null {
  const custom = redactions(readObject(join(homeOf(opts), '.config', 'entire', 'settings.json')) ?? {});
  const words = Object.entries(custom).filter(([name]) => OURS.test(name))
    .map(([, pattern]) => (typeof pattern === 'string' ? /^\(\?i\)((?:\\.|[^\\.+*?()|[\]{}^$])+)$/.exec(pattern)?.[1]?.replace(/\\(.)/g, '$1') : undefined));
  return words.every((word) => word !== undefined) ? (words as string[]) : null;
}

// Entire is asked in an empty repository of its own: its check reads the settings of the user from anywhere.
async function checked(home: string, opts: ToolOptions): Promise<void> {
  const dir = mkdtempSync(join(home, 'entire-check-'));
  try {
    await git(dir, ['init', '-q'], opts);
    await entire(dir, ['redaction-config', '--json'], opts);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// No message here may hold a word, and neither may the journal: only its first entry is kept, from before murmur wrote any.
export async function setWords(home: string, words: string[], opts: ToolOptions = {}): Promise<{ reason: string } | null> {
  if (words.some((word) => [...word.trim()].length < 3)) return { reason: 'a word needs at least 3 characters' };
  if (findTool('entire', opts) === null) return { reason: 'Entire was not found on this computer' };
  const file = join(homeOf(opts), '.config', 'entire', 'settings.json');
  let data: Fields;
  try {
    data = readObject(file) ?? {};
  } catch (e) {
    return { reason: whyOf(e) };
  }
  if (words.length === 0 && !Object.keys(redactions(data)).some((name) => OURS.test(name))) return null;
  const before = stateOf(file);
  const first = !readEntire(home).changes.some((c) => c.file === file);
  if (first) changes(home, (all) => [...all, entryOf(null, file, before)]);
  try {
    // In one move, since Entire can read it at any time, and through a link to the file it stands for.
    const target = before.had === null ? file : realpathSync(file);
    // The owner's words are in it, so nobody else can read it, not for a moment.
    rmSync(target + '.murmur', { force: true });
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target + '.murmur', asJson(withWords(data, words)), { mode: 0o600 });
    renameSync(target + '.murmur', target);
    await checked(home, opts);
  } catch {
    put(file, before);
    if (first) changes(home, (all) => all.filter((c) => c.file !== file));
    return { reason: 'Entire does not take these words; its settings are as before' };
  }
  // One that somebody else changed since keeps its old mark, so only murmur's words are taken out of it later.
  changes(home, (all) => all.map((c) => (c.file === file && (first || c.left === leftOf(before)) ? { ...c, left: leftOf(stateOf(file)) } : c)));
  return null;
}

// Without the end of a step the hash is missing: then only what shows Entire's or murmur's hand counts as theirs.
function marked(c: Change, now: State): boolean {
  const name = basename(c.file);
  const text = textOf(now.had);
  const added = (mark: string): boolean => text.includes(mark) && !textOf(c.had).includes(mark);
  if (name.endsWith(PRE)) return alike(now, stateOf(c.file.slice(0, -PRE.length)));
  if (name.endsWith('.lock')) return text === '';
  if (name === 'checkpoint-push-policy') return text.trim() === 'manual';
  if (name === 'exclude' || name === '.gitignore') return added('.entire');
  if (HOOKS.includes(name) || basename(dirname(c.file)) === '.claude') return added('entire hooks ');
  return basename(dirname(c.file)) === '.entire' ? text.includes('"enabled"') : /"murmur-\d+"/.test(text);
}

// One key goes back to what it was, and a level that only held it goes too.
function giveBack(now: Fields, old: Fields, [key, ...rest]: string[]): void {
  if (rest.length === 0) {
    if (key! in old) now[key!] = old[key!];
    else delete now[key!];
    return;
  }
  const inner = now[key!];
  if (typeof inner !== 'object' || inner === null) return;
  giveBack(inner as Fields, fieldsOf(old[key!]), rest);
  if (Object.keys(inner).length === 0 && !(key! in old)) delete now[key!];
}

// Entire's hooks and the rule about its folder, without what was there before.
function withoutEntire(data: Fields, had: string): void {
  const ours = (value: unknown, mark: string): boolean => typeof value === 'string' && value.includes(mark) && !had.includes(JSON.stringify(value));
  const hooks = fieldsOf(data.hooks);
  for (const [event, groups] of Object.entries(hooks)) {
    const kept = listOf(groups).flatMap((group) => {
      const commands = listOf(fieldsOf(group).hooks);
      const others = commands.filter((h) => !ours(fieldsOf(h).command, 'entire hooks '));
      return others.length === commands.length ? [group] : others.length === 0 ? [] : [{ ...fieldsOf(group), hooks: others }];
    });
    if (kept.length === 0) delete hooks[event];
    else hooks[event] = kept;
  }
  if (data.hooks !== undefined && Object.keys(hooks).length === 0) delete data.hooks;
  const permissions = fieldsOf(data.permissions);
  if (!Array.isArray(permissions.deny)) return;
  permissions.deny = permissions.deny.filter((rule) => !ours(rule, '.entire/'));
  if ((permissions.deny as unknown[]).length === 0) delete permissions.deny;
  if (Object.keys(permissions).length === 0) delete data.permissions;
}

// A JSON file that changed since: only what murmur or Entire set goes back.
function undoKeys(c: Change, now: State): void {
  const data = readObject(c.file)!;
  const old = c.had === null ? {} : (JSON.parse(textOf(c.had)) as Fields);
  const parent = basename(dirname(c.file));
  if (parent === '.claude') {
    withoutEntire(data, JSON.stringify(old));
  } else {
    const paths = parent === '.entire'
      ? KEYS
      : Object.keys({ ...redactions(data), ...redactions(old) }).filter((n) => OURS.test(n)).map((n) => ['user_redaction', 'all', 'custom_redactions', n]);
    for (const path of paths) giveBack(data, old, path);
  }
  if (c.had === null && Object.keys(data).length === 0) {
    rmSync(c.file);
    return;
  }
  writeJson(c.file, data);
  // Only murmur's words made the user's settings private.
  chmodSync(c.file, (c.repo === null ? c.mode : undefined) ?? now.mode!);
}

// Entire leaves its rules, its log and empty folders behind (tmp/, and one in metadata/ for each session).
const onlyLeftovers = (dir: string): boolean => readdirSync(dir, { withFileTypes: true }).every((e) =>
  e.name === '.gitignore' || (e.isDirectory() && (e.name === 'logs' ||
    readdirSync(join(dir, e.name), { recursive: true, withFileTypes: true }).every((inside) => inside.isDirectory()))));

// Null when the entry is done with.
function undo(c: Change, mine: Change[], kept: Change[]): Kept | null {
  const now = stateOf(c.file);
  const name = basename(c.file);
  if (now.dir) {
    if (name === '.entire') {
      if (!onlyLeftovers(c.file)) return { why: 'it holds files that are not murmur\'s' };
      rmSync(c.file, { recursive: true });
    } else if (readdirSync(c.file).length === 0) {
      rmdirSync(c.file);
    }
    return null;
  }
  if (same(c, now)) return null;
  // The folder decides about its .gitignore.
  if (name === '.gitignore' && mine.some((o) => o.file === dirname(c.file) && basename(o.file) === '.entire')) return null;
  if (name.endsWith(PRE) && kept.some((k) => k.file === c.file.slice(0, -PRE.length))) return { why: 'the hook beside it still calls it' };
  if (name === 'exclude' && kept.some((k) => k.repo === c.repo && basename(k.file) === '.entire')) return { why: '.entire/ is still there, and would show up in git status' };
  // Gone since: there is nothing to take out. A hook comes back, or the own one in .pre-entire would be lost with it.
  if (gone(now)) {
    if (HOOKS.includes(name)) put(c.file, c);
    return null;
  }
  if (c.left === null ? marked(c, now) : leftOf(now) === c.left) {
    put(c.file, c);
    return null;
  }
  if (name.endsWith('.json')) {
    undoKeys(c, now);
    return null;
  }
  const text = textOf(now.had);
  if (name === 'exclude') {
    if (!textOf(c.had).split('\n').includes('.entire/')) writeFileSync(c.file, text.split('\n').filter((line) => line !== '.entire/').join('\n'));
    return null;
  }
  if (!HOOKS.includes(name)) return { why: 'changed since murmur wrote it' };
  return { why: 'changed since murmur set it up: take these lines out', lines: text.split('\n').filter((l) => l.includes('entire hooks git')).map((l) => l.trim()) };
}

export async function takeBack(home: string, shared: string | null): Promise<Array<{ file: string; why: string; lines?: string[] }>> {
  const mine = readEntire(home).changes.filter((c) => shared === null || c.repo === shared);
  const kept: Change[] = [];
  const told = new Map<string, Kept & { file: string }>();
  for (const c of [...mine].reverse()) {
    let why: Kept | null;
    try {
      why = c.repo !== null && !existsSync(c.repo) ? null : undo(c, mine, kept);
    } catch (e) {
      why = { why: whyOf(e) };
    }
    if (why === null) {
      const done = JSON.stringify(c);
      changes(home, (all) => all.filter((o) => JSON.stringify(o) !== done));
    } else {
      kept.push(c);
      if (!told.has(c.file)) told.set(c.file, { file: c.file, ...why });
    }
  }
  return [...told.values()];
}
