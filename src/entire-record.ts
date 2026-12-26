// Runs beside the hook of a Claude session. In compare mode it notes the event it would have passed on to Entire.
// It never throws and never prints: the hook's answer is not its business.
import { realpathSync, statSync } from 'node:fs';
import { appendFile, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { getPaths } from './config.js';
import { readEntire, recorderOf } from './entire.js';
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

async function reposOf(file: EntireFile, folder: string, cwd: string, env: NodeJS.ProcessEnv): Promise<Picked[]> {
  const at = real(folder);
  if (file.folders.some((f) => real(f) === at)) return file.repos.filter((r) => real(dirname(r.dir)) === at);
  if (file.repos.length === 0) return [];
  const shared = (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { env })).trim();
  return file.repos.filter((r) => r.shared === shared);
}

function beganAt(path: unknown): number | undefined {
  if (typeof path !== 'string') return undefined;
  // 0 on a file system that does not keep it.
  return statSync(path, { throwIfNoEntry: false })?.birthtimeMs || undefined;
}

export async function record(event: HookEvent, stdinText: string, opts: { env?: NodeJS.ProcessEnv; cwd?: string; now?: number } = {}): Promise<void> {
  try {
    const env = opts.env ?? process.env;
    const { home } = getPaths(env.MURMUR_HOME);
    const file = readEntire(home);
    if (file.mode !== 'compare') return;
    const at = opts.now ?? Date.now();
    if (event === 'session-start') {
      const oldest = day(at - KEPT_MS);
      for (const name of await readdir(home)) {
        if ((NOTES.exec(name)?.[1] ?? oldest) < oldest) await rm(join(home, name), { force: true });
      }
    }
    const payload = JSON.parse(stdinText) as Record<string, unknown>;
    const session = payload.session_id;
    const folder = env.CLAUDE_PROJECT_DIR || payload.cwd;
    if (typeof session !== 'string' || session === '' || typeof folder !== 'string') return;
    const repos = await reposOf(file, folder, opts.cwd ?? process.cwd(), env);
    if (repos.length === 0) return;
    const by = recorderOf(folder, { env });
    const began = beganAt(payload.transcript_path);
    const lines = repos.map((r) => JSON.stringify({ at, event, session, shared: r.shared, by, began } satisfies Record<keyof Note, unknown>) + '\n');
    await appendFile(join(home, 'entire-notes-' + day(at) + '.jsonl'), lines.join(''), { mode: 0o600 });
  } catch {
    // A note that is lost shows as a miss in the comparison; the session must not notice.
  }
}
