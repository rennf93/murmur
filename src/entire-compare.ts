// Which recorded commits murmur would have missed: the checkpoints of the picked repositories held against the notes. Read only.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readEntire } from './entire.js';
import { NOTES } from './entire-record.js';
import type { Note } from './entire-record.js';
import { checkpoints, log } from './work.js';
import type { GitOptions } from './work.js';

export interface Pair { repo: string; sha: string; title: string; at: number; session: string }
export interface Compared {
  from: Array<{ repo: string; at: number }>;
  both: number;
  missed: Pair[];
  unrecorded: Array<{ repo: string; session: string }>;
  // From before compare went on: a turn that was under way, or work renewed since by a rebase or an amend.
  early: number;
  entireOwn: number;
  // Commits that name a checkpoint of which nothing is on this computer.
  elsewhere: number;
  reason?: string;
}

const DAY_MS = 86_400_000;
// Git keeps whole seconds, a note milliseconds: a commit's time ends with its second.
const SECOND = 999;
const CHECKPOINT = /^[0-9A-Za-z]{26}$/;

// In the order they were noted. A damaged line is passed over: what it would have shown counts as missed.
function notesOf(home: string): Note[] {
  let names: string[];
  try {
    names = readdirSync(home);
  } catch {
    return [];
  }
  const notes = names.filter((name) => NOTES.test(name)).flatMap((name) => readFileSync(join(home, name), 'utf8').split('\n')).flatMap((line) => {
    try {
      const note = JSON.parse(line) as Note;
      return Number.isFinite(note.at) && typeof note.event === 'string' && typeof note.session === 'string' && typeof note.shared === 'string' ? [note] : [];
    } catch {
      return [];
    }
  });
  return notes.sort((a, b) => a.at - b.at);
}

const own = (notes: Note[]): boolean => notes.length > 0 && notes.every((n) => n.by === 'project');

// Whether a commit of these times lies between a prompt and the next stop.
function duringTurn(notes: Note[], commits: number[]): boolean {
  let prompt: number | undefined;
  for (const note of notes) {
    if (note.event === 'prompt') prompt = note.at;
    if (note.event !== 'stop' || prompt === undefined) continue;
    const from = prompt;
    if (commits.some((at) => at + SECOND >= from && at <= note.at)) return true;
    prompt = undefined;
  }
  return false;
}

export async function compare(home: string, opts: { days?: number; now?: number } & GitOptions = {}): Promise<Compared> {
  const now = opts.now ?? Date.now();
  const earliest = now - Math.min(opts.days ?? 7, 30) * DAY_MS;
  const all = notesOf(home);
  const result: Compared = { from: [], both: 0, missed: [], unrecorded: [], early: 0, entireOwn: 0, elsewhere: 0 };
  for (const repo of readEntire(home).repos) {
    const from = Math.max(repo.since, earliest);
    result.from.push({ repo: repo.name, at: from });
    const sessions = new Map<string, Note[]>();
    for (const note of all) {
      if (note.shared !== repo.shared) continue;
      const list = sessions.get(note.session);
      if (list === undefined) sessions.set(note.session, [note]);
      else list.push(note);
    }
    try {
      // A day of margin: git stops at an older commit, and one dated out of order may have newer ones behind it.
      const logged = await log(repo.dir, ['--exclude=refs/entire/*', '--exclude=refs/stash', '--all', '--since=' + new Date(from - DAY_MS).toISOString()], opts);
      const commits = logged.filter((c) => c.at >= from);
      const read = await checkpoints(repo.dir, [...new Set(commits.flatMap((c) => c.checkpoints).filter((id) => CHECKPOINT.test(id)))], opts);
      const named = new Set<string>();
      for (const commit of commits) {
        const counted = new Set<string>();
        // The earlier time: after a rebase or an amend the note must still be older than the work.
        const made = Math.min(commit.at, commit.authored);
        if (commit.checkpoints.some((id) => !read.has(id))) result.elsewhere += 1;
        for (const id of commit.checkpoints) {
          const checkpoint = read.get(id);
          if (typeof checkpoint === 'string') result.reason ??= checkpoint;
          if (typeof checkpoint !== 'object') continue;
          checkpoint.sessions.forEach((session, i) => {
            named.add(session);
            if (checkpoint.agents[i] !== 'Claude Code' || counted.has(session)) return;
            counted.add(session);
            const notes = sessions.get(session) ?? [];
            if (own(notes)) result.entireOwn += 1;
            else if (notes.some((n) => (n.event === 'prompt' || n.event === 'stop') && n.at <= made + SECOND)) result.both += 1;
            else if (made < repo.since || notes.some((n) => n.at > made && typeof n.began === 'number' && n.began < repo.since)) result.early += 1;
            else result.missed.push({ repo: repo.name, sha: commit.sha, title: commit.title, at: commit.at, session });
          });
        }
      }
      const times = commits.map((c) => c.at);
      for (const [session, notes] of sessions) {
        if (!named.has(session) && !own(notes) && duringTurn(notes, times)) result.unrecorded.push({ repo: repo.name, session });
      }
    } catch {
      result.reason ??= 'a repository on this computer cannot be read';
    }
  }
  return result;
}
