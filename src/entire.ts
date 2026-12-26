// What this computer is set to do with Entire (entire.json), and a look at how its repositories record. The look writes nothing.
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import type { Change } from './entire-setup.js';
import { block, readObject, replaceFile } from './jsonfile.js';
import { findRepos, git, repoName } from './work.js';
import type { GitOptions, Repo } from './work.js';

export type Mode = 'off' | 'compare' | 'record';
export type Place = 'as-is' | 'private' | 'here' | 'code';
export interface Picked { dir: string; shared: string; name: string; place: Place; since: number; remote?: string }
export interface EntireFile { mode: Mode; repos: Picked[]; folders: string[]; limitMb: number; changes: Change[] }

const MODES: readonly unknown[] = ['off', 'compare', 'record'];
const PLACES: readonly unknown[] = ['as-is', 'private', 'here', 'code'];
const LIMIT_MB = 100;
const SCRIPT_BYTES = 64 * 1024;
const VERSION_MS = 10_000;

type Fields = Record<string, unknown>;
const fieldsOf = (v: unknown): Fields => (typeof v === 'object' && v !== null ? (v as Fields) : {});
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';

const fileOf = (home: string): string => join(home, 'entire.json');

function picked(value: unknown): Picked[] {
  const { dir, shared, name, place, since, remote } = fieldsOf(value);
  if (!isText(dir) || !isText(shared) || !isText(name) || !PLACES.includes(place) || !Number.isFinite(since)) return [];
  return [{ dir, shared, name, place: place as Place, since: since as number, ...(isText(remote) ? { remote } : {}) }];
}

export function readEntire(home: string): EntireFile {
  const read = fieldsOf(readObject(fileOf(home)));
  return {
    mode: MODES.includes(read.mode) ? (read.mode as Mode) : 'off',
    repos: listOf(read.repos).flatMap(picked),
    folders: listOf(read.folders).filter(isText),
    limitMb: Number.isFinite(read.limitMb) && (read.limitMb as number) > 0 ? (read.limitMb as number) : LIMIT_MB,
    changes: listOf(read.changes).filter((c): c is Change => isText(fieldsOf(c).file)),
  };
}

export function writeEntire(home: string, change: (now: EntireFile) => EntireFile): EntireFile {
  return replaceFile(home, fileOf(home), block, () => {
    const now = readEntire(home);
    const mode = now.mode;
    const since = new Map(now.repos.map((r) => [r.shared, r.since]));
    const next = change(now);
    const at = Date.now();
    next.repos = next.repos.map((r) => ({ ...r, since: next.mode === mode ? (since.get(r.shared) ?? at) : at }));
    return [next, next];
  });
}

export interface FoundRepo {
  dir: string;
  shared: string;
  name: string;
  enabled: boolean;
  settings: 'project' | 'local' | null;
  goesTo: string | null;
  upload: 'automatic' | 'manual' | 'off';
  hooksDir: string;
  hooksOutside: boolean;
  hooked: boolean;
  recorder: 'project' | 'user' | null;
  // No commit on this computer: one just made, or a clone that only holds checkpoints.
  empty: boolean;
}
// What Entire does in a checkout on its own. everywhere: no settings there, but its switch for all repositories is on. remote: null is the origin.
export interface Own extends Pick<FoundRepo, 'settings' | 'enabled' | 'upload' | 'recorder' | 'empty'> { everywhere: boolean; remote: string | null }
export interface Found { version: string | null; recentEnough: boolean; user: boolean; repos: FoundRepo[] }

// Empty for a file that is missing or damaged.
function jsonOf(file: string): Fields {
  try {
    return fieldsOf(readObject(file));
  } catch {
    return {};
  }
}

// Undefined for anything but a file small enough to be a script.
function textOf(file: string, max = SCRIPT_BYTES): string | undefined {
  try {
    const stat = statSync(file);
    return stat.isFile() && stat.size <= max ? readFileSync(file, 'utf8') : undefined;
  } catch {
    return undefined;
  }
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

const calls = (text: string): boolean => text.includes('entire hooks ');

// An absolute path in a command: in quotes, or a word of its own.
const PATHS = /"(\/[^"]+)"|'(\/[^']+)'|(?<![^\s=;&|(])(\/[^\s"';&|<>()]+)/g;

// The variables a path in a hook can start with: with only the variable in quotes, inside quotes, or bare.
const NAMES = '(~|\\$\\{?(?:HOME|CLAUDE_PROJECT_DIR)\\}?)';
const REST = '(\\/[^\\s"\';&|<>()]*)';
const VARIABLES = new RegExp('"' + NAMES + '"' + REST + '|(?<=")' + NAMES + '(?=\\/)|(?<![^\\s=;&|(])' + NAMES + REST, 'g');

interface Dirs { home: string; project?: string }

// A path that was not in quotes gets them: the folder's name may have a space.
function expanded(command: string, { home, project }: Dirs): string {
  return command.replace(VARIABLES, (all: string, alone?: string, after?: string, inside?: string, bare?: string, rest?: string) => {
    const dir = (alone ?? inside ?? bare)!.includes('CLAUDE') ? project : home;
    if (dir === undefined) return all;
    return inside === undefined ? '"' + dir + (after ?? rest) + '"' : dir;
  });
}

function records(value: unknown, dirs: Dirs): boolean {
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(value).some(([key, v]) => key === 'command' && typeof v === 'string'
    ? calls(v) || [...expanded(v, dirs).matchAll(PATHS)].some((m) => calls(textOf(m[1] ?? m[2] ?? m[3]!) ?? ''))
    : records(v, dirs));
}

const hookRecords = (file: string, dirs: Dirs): boolean => records(jsonOf(file).hooks, dirs);

const globalOn = (home: string): boolean => jsonOf(join(home, '.config', 'entire', 'settings.json')).global_enable === true;

function userRecords(dirs: Dirs): boolean {
  return hookRecords(join(dirs.home, '.claude', 'settings.json'), dirs) || globalOn(dirs.home);
}

export function recorderOf(project: string, opts: { env?: NodeJS.ProcessEnv } = {}): 'project' | 'user' | null {
  const home = (opts.env ?? process.env).HOME ?? homedir();
  const dirs = { home, project };
  // For a session started in the home folder the project's files are the user's.
  if (real(project) !== real(home) && ['settings.json', 'settings.local.json'].some((name) => hookRecords(join(project, '.claude', name), dirs))) return 'project';
  return userRecords(dirs) ? 'user' : null;
}

async function versionOf(env: NodeJS.ProcessEnv): Promise<string | null> {
  // Loaded here: a hook reads entire.json and needs none of the models.
  const { findTool } = await import('./models.js');
  const tool = findTool('entire', { env });
  if (tool === null) return null;
  return new Promise((resolve) => {
    const child = execFile(tool.file, ['version'], { env: { ...tool.env, ENTIRE_NO_AUTO_UPDATE: '1' }, timeout: VERSION_MS, killSignal: 'SIGKILL' },
      (error, stdout) => resolve(error ? null : (/\d+\.\d+\.\d+/.exec(stdout)?.[0] ?? null)));
    // Nothing is said to it, and it must not wait for something.
    child.stdin?.end();
  });
}

function atLeast(version: string, wanted: number[]): boolean {
  const have = version.split('.').map(Number);
  const at = wanted.findIndex((n, i) => have[i] !== n);
  return at === -1 || have[at]! > wanted[at]!;
}

const within = (folder: string, path: string): boolean => {
  const way = relative(folder, path);
  return !way.startsWith('..') && !isAbsolute(way);
};

const settingsOf = (dir: string): { project: string; local: string; merged: Fields; strategy: Fields } => {
  const project = join(dir, '.entire', 'settings.json');
  const local = join(dir, '.entire', 'settings.local.json');
  const committed = jsonOf(project);
  const own = jsonOf(local);
  return { project, local, merged: { ...committed, ...own }, strategy: { ...fieldsOf(committed.strategy_options), ...fieldsOf(own.strategy_options) } };
};

// The checkpoint_remote Entire takes, the local setting over the committed one.
export function checkpointRemoteOf(dir: string): string | null {
  const { provider, repo } = fieldsOf(settingsOf(dir).strategy.checkpoint_remote);
  return isText(provider) && isText(repo) ? provider + ':' + repo : null;
}

// From files alone: the dashboard asks every 10 s.
function emptyAt(shared: string): boolean {
  if (statSync(join(shared, 'packed-refs'), { throwIfNoEntry: false })) return false;
  try {
    return readdirSync(join(shared, 'refs', 'heads')).length === 0;
  } catch {
    return false;
  }
}

export function ownOf(dir: string, shared: string, opts: { env?: NodeJS.ProcessEnv } = {}): Own {
  const { project, local, merged, strategy } = settingsOf(dir);
  const settings = statSync(project, { throwIfNoEntry: false }) ? 'project' : statSync(local, { throwIfNoEntry: false }) ? 'local' : null;
  const manual = textOf(join(shared, 'entire', 'checkpoint-push-policy'))?.trim() === 'manual';
  return {
    settings,
    enabled: settings !== null && merged.enabled !== false,
    everywhere: settings === null && globalOn((opts.env ?? process.env).HOME ?? homedir()),
    upload: strategy.push_sessions === false || merged.push_sessions === false ? 'off' : manual ? 'manual' : 'automatic',
    remote: checkpointRemoteOf(dir),
    recorder: recorderOf(dir, opts),
    empty: emptyAt(shared),
  };
}

// The main checkouts among these folders, by their files alone.
export function checkouts(dirs: string[], opts: { env?: NodeJS.ProcessEnv } = {}): Array<{ name: string; dir: string; own: Own }> {
  return dirs.flatMap((dir) => {
    const shared = join(dir, '.git');
    try {
      return statSync(shared).isDirectory() ? [{ name: basename(dir), dir, own: ownOf(dir, shared, opts) }] : [];
    } catch {
      return [];
    }
  });
}

async function look(repo: Repo, opts: GitOptions): Promise<FoundRepo> {
  // A worktree stands for its main checkout.
  const dir = basename(repo.shared) === '.git' ? dirname(repo.shared) : repo.dir;
  const { settings, enabled, upload, remote, recorder, empty } = ownOf(dir, repo.shared, opts);
  const ask = (args: string[]): Promise<string> => git(dir, args, opts).then((out) => out.trim(), () => '');
  const hooksDir = await ask(['rev-parse', '--path-format=absolute', '--git-path', 'hooks']);
  return {
    dir,
    shared: repo.shared,
    name: repo.name,
    enabled,
    settings,
    goesTo: remote ?? repoName(await ask(['config', '--get', 'remote.origin.url'])),
    upload,
    hooksDir,
    hooksOutside: hooksDir !== '' && !within(dir, hooksDir) && !within(repo.shared, hooksDir),
    hooked: hooksDir !== '' && ['prepare-commit-msg', 'post-commit'].some((name) => textOf(join(hooksDir, name))?.includes('entire hooks git') === true),
    recorder,
    empty,
  };
}

export async function inspect(folders: string[], opts: GitOptions = {}): Promise<Found> {
  const env = opts.env ?? process.env;
  const repos = new Map<string, Repo>();
  for (const folder of folders) {
    for (const repo of await findRepos(folder, opts)) repos.set(repo.shared, repo);
  }
  const version = await versionOf(env);
  const found: FoundRepo[] = [];
  for (const repo of repos.values()) found.push(await look(repo, opts));
  return { version, recentEnough: version !== null && atLeast(version, [0, 14, 1]), user: userRecords({ home: env.HOME ?? homedir() }), repos: found };
}
