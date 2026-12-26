// Runs beside the hook of a Claude session. In compare mode it notes the event it would have passed on to Entire, in record mode it passes it on.
// It never throws and never prints: the hook's answer is not its business.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { appendFile, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { getPaths } from './config.js';
import { readEntire, recorderOf } from './entire.js';
import { block, readObject, replaceFile } from './jsonfile.js';
import type { EntireFile, Picked } from './entire.js';
import type { HookEvent } from './protocol.js';
import { git } from './work.js';

export interface Note {
  at: number;
  event: HookEvent;
  session: string;
  shared: string;
  by: 'project' | 'user' | null;
  began?: number;
}

// What recording could not do (entire-state.json). Never a word of a conversation.
export interface State {
  // By the Git folder of the repository: the last event Entire did not get.
  lost: Record<string, { at: number; event: HookEvent; why: string }>;
  // Sessions over the size limit, with when their last session-end was sent.
  sessions: Record<string, { mb: number; at: number }>;
  // By the Git folder: what the last upload found. Never a value, not its first characters either.
  uploads: Record<string, Upload>;
}
export interface Upload { at: number; waiting: number; held: number; kinds: string[]; uploaded: number; changed: number; failed: number; why?: string }

const ENTIRE_EVENT: Partial<Record<HookEvent, string>> = { 'session-start': 'session-start', prompt: 'user-prompt-submit', stop: 'stop', 'session-end': 'session-end' };
// Claude Code gives a prompt hook 30 s and then throws murmur's messages away with it.
const LIMIT_MS: Partial<Record<HookEvent, number>> = { 'session-start': 10_000, prompt: 10_000, stop: 30_000, 'session-end': 30_000 };
const MB = 1024 * 1024;

export const NOTES = /^entire-notes-(\d{4}-\d{2}-\d{2})\.jsonl$/;
const KEPT_MS = 30 * 86_400_000;
const day = (at: number): string => new Date(at).toISOString().slice(0, 10);

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

// With each repository, the folder Entire runs in for it: the process folder, or the repository below a picked folder.
async function reposOf(file: EntireFile, folder: string, cwd: string, env: NodeJS.ProcessEnv): Promise<Array<Picked & { run: string }>> {
  const at = real(folder);
  if (file.folders.some((f) => real(f) === at)) return file.repos.filter((r) => real(dirname(r.dir)) === at).map((r) => ({ ...r, run: r.dir }));
  if (file.repos.length === 0) return [];
  const shared = (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { env })).trim();
  return file.repos.filter((r) => r.shared === shared).map((r) => ({ ...r, run: cwd }));
}

function beganAt(path: unknown): number | undefined {
  if (typeof path !== 'string') return undefined;
  // 0 on a file system that does not keep it.
  return statSync(path, { throwIfNoEntry: false })?.birthtimeMs || undefined;
}

interface Options { env?: NodeJS.ProcessEnv; cwd?: string; now?: number; cli?: string }
interface Seen {
  env: NodeJS.ProcessEnv;
  cwd: string;
  at: number;
  home: string;
  file: EntireFile;
  payload: Record<string, unknown>;
  session: string;
  folder: string;
  repos: Array<Picked & { run: string }>;
}

// Null where there is nothing to do: off, or no picked repository for this session.
async function seenBy(event: HookEvent, stdinText: string, opts: Options): Promise<Seen | null> {
  const env = opts.env ?? process.env;
  const { home } = getPaths(env.MURMUR_HOME);
  const file = readEntire(home);
  if (file.mode === 'off' || (file.mode === 'record' && file.repos.length === 0)) return null;
  const at = opts.now ?? Date.now();
  if (file.mode === 'compare' && event === 'session-start') {
    const oldest = day(at - KEPT_MS);
    for (const name of await readdir(home)) {
      if ((NOTES.exec(name)?.[1] ?? oldest) < oldest) await rm(join(home, name), { force: true });
    }
  }
  const payload = JSON.parse(stdinText) as Record<string, unknown>;
  const session = payload.session_id;
  const folder = env.CLAUDE_PROJECT_DIR || payload.cwd;
  if (typeof session !== 'string' || session === '' || typeof folder !== 'string') return null;
  const cwd = opts.cwd ?? process.cwd();
  const repos = await reposOf(file, folder, cwd, env);
  if (repos.length === 0) return null;
  // Somebody else passes the events on: the same one twice doubles the prompts.
  if (file.mode === 'record' && recorderOf(folder, { env }) !== null) return null;
  return { env, cwd, at, home, file, payload, session, folder, repos };
}

const stateFile = (home: string): string => join(home, 'entire-state.json');

// A damaged state must not stop the recording: it starts again.
export function readState(home: string): State {
  let read: Partial<State> = {};
  try {
    read = readObject(stateFile(home)) ?? {};
  } catch {
    // As said above.
  }
  return { lost: read.lost ?? {}, sessions: read.sessions ?? {}, uploads: read.uploads ?? {} };
}

export function changeState(home: string, change: (state: State) => void): void {
  replaceFile(home, stateFile(home), block, () => {
    const state = readState(home);
    change(state);
    return [state, null];
  });
}

// A worktree without Entire's local settings links no commit, so the main checkout's go there first. Nothing is written for an as-is repository.
async function copySettings(home: string, repo: Picked & { run: string }, env: NodeJS.ProcessEnv): Promise<void> {
  if (repo.place === 'as-is') return;
  const top = (await git(repo.run, ['rev-parse', '--path-format=absolute', '--show-toplevel'], { env })).trim();
  const from = join(repo.dir, '.entire', 'settings.local.json');
  const to = join(top, '.entire', 'settings.local.json');
  if (top === repo.dir || !existsSync(from) || existsSync(to)) return;
  const { journaled } = await import('./entire-setup.js');
  await journaled(home, repo.shared, [dirname(to), to], () => {
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  });
}

// Side by side, and the turn waits: detached events could overtake each other. Entire's output is thrown away.
async function passOn(seen: Seen, event: HookEvent, stdinText: string): Promise<void> {
  const { findTool, runTool } = await import('./models.js');
  await Promise.all(seen.repos.map(async (repo) => {
    try {
      await copySettings(seen.home, repo, seen.env);
      const tool = findTool('entire', { env: seen.env });
      if (tool === null) throw new Error('Entire was not found');
      const run = await runTool(tool.file, ['hooks', 'claude-code', ENTIRE_EVENT[event]!],
        { cwd: repo.run, env: { ...tool.env, ENTIRE_NO_AUTO_UPDATE: '1' }, input: stdinText, limitMs: LIMIT_MS[event]! });
      if (run.code !== 0) throw new Error('Entire ended with ' + String(run.code));
    } catch (e) {
      changeState(seen.home, (state) => { state.lost[repo.shared] = { at: seen.at, event, why: (e as Error).message }; });
    }
  }));
}

// `murmur entire upload` in a process of its own, with the payload of a session-end or nothing on stdin.
async function leaveBehind(cli: string, input: string | null, seen: Seen): Promise<void> {
  const child = spawn(process.execPath, [cli, 'entire', 'upload'], { cwd: seen.cwd, env: seen.env, detached: true, stdio: [input === null ? 'ignore' : 'pipe', 'ignore', 'ignore'] });
  child.on('error', () => {});
  const { stdin } = child;
  if (stdin !== null) {
    stdin.on('error', () => {});
    await new Promise<void>((done) => { stdin.end(input, () => done()); });
  }
  child.unref();
}

async function pass(seen: Seen, event: HookEvent, stdinText: string, cli: string): Promise<void> {
  if (readState(seen.home).sessions[seen.session] !== undefined) return;
  const path = seen.payload.transcript_path;
  const size = typeof path === 'string' ? (statSync(path, { throwIfNoEntry: false })?.size ?? 0) : 0;
  const long = size > seen.file.limitMb * MB;
  if (long) changeState(seen.home, (state) => { state.sessions[seen.session] = { mb: Math.round(size / MB), at: seen.at }; });
  // All hooks of a session-end share 1.5 s. A transcript over the limit gets one last session-end.
  if (long || event === 'session-end') return leaveBehind(cli, stdinText, seen);
  await passOn(seen, event, stdinText);
  if (event === 'stop' && seen.repos.some((r) => r.place === 'private' || r.place === 'code')) await leaveBehind(cli, null, seen);
}

export async function record(event: HookEvent, stdinText: string, opts: Options = {}): Promise<void> {
  try {
    const seen = await seenBy(event, stdinText, opts);
    if (seen === null) return;
    if (seen.file.mode === 'record') return await pass(seen, event, stdinText, opts.cli ?? process.argv[1]!);
    const { at, session, payload } = seen;
    const by = recorderOf(seen.folder, { env: seen.env });
    const began = beganAt(payload.transcript_path);
    const lines = seen.repos.map((r) => JSON.stringify({ at, event, session, shared: r.shared, by, began } satisfies Record<keyof Note, unknown>) + '\n');
    await appendFile(join(seen.home, 'entire-notes-' + day(at) + '.jsonl'), lines.join(''), { mode: 0o600 });
  } catch {
    // A note that is lost shows as a miss in the comparison; the session must not notice.
  }
}

// In the process record() left behind: the session-end reaches Entire for each repository.
export async function sessionEnd(stdinText: string, opts: Options = {}): Promise<void> {
  try {
    const seen = await seenBy('session-end', stdinText, opts);
    if (seen?.file.mode === 'record') await passOn(seen, 'session-end', stdinText);
  } catch {
    // Nobody reads what this process says.
  }
}
