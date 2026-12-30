// Whether the agents record and remember: each repository of the last week, and the sessions Entire has of the last month.

import { dirname, join } from 'node:path';
import { ownOf } from './entire.js';
import { ask, failed, fieldsOf, listOf, said, tell, timeOf } from './entire-api.js';
import type { Answer, EntireOptions } from './entire-api.js';
import { brainData } from './entire-memories.js';
import { block, readObject, replaceFile } from './jsonfile.js';
import { git, log, pooled } from './work.js';
import type { Repo } from './work.js';

const DAY_MS = 86_400_000;
const WEEK = 7;
const RECORDED = 0.9;
const WAITING_MAX = 20;
const FILE = 'entire-memories.json';

// setup in place of checkpoints and waiting: Entire is not set up there, so it says nothing about either.
export type Mark = 'checkpoints' | 'setup' | 'waiting' | 'memories';

export interface AgentRepo {
  repo: string;
  // The owner's own of the last 7 days, without merges, and how many of them name a checkpoint.
  commits: number;
  recorded: number;
  // Checkpoints that are not uploaded yet, and what sends them; null when it cannot be said.
  waiting: number | null;
  upload: Outgoing['upload'] | null;
  // New in the last 7 days. since (YYYY-MM-DD) is the day counted from where that is not the last 7 days: a younger first count,
  // or an older one with something new since. Null when Brain did not say.
  memories: { added: number; since: string | null } | null;
  // When Brain was last asked here.
  asked: number | null;
  // What looks wrong.
  marks: Mark[];
}

export interface AgentSession {
  id: string;
  // Null for a session murmur does not know.
  handle: string | null;
  name: string;
  agent: string;
  // owner/name, each once.
  repos: string[];
  at: number;
}

export interface Agents {
  // The most commits first.
  repos: AgentRepo[];
  // The newest first; null while Entire has not answered, or did not.
  sessions: AgentSession[] | null;
  // False: Brain is not on this computer.
  brain: boolean;
  // repo is '' for the sessions.
  failed: Array<{ repo: string; text: string }>;
}

// The checkpoints that are only here, and what sends them: the next git push, `entire checkpoint push`, or nothing.
export interface Outgoing {
  ids: Set<string>;
  upload: 'automatic' | 'manual' | 'off';
}

export interface AgentsSource {
  set: EntireOptions;
  home: string;
  checkouts: Repo[];
  // Null when it cannot be said.
  outgoing(repo: string): Promise<Outgoing | null>;
  handles(ids: string[]): Promise<Record<string, string>>;
}

type Counts = Record<string, Record<string, number>>;

const dayOf = (time: number): string => new Date(time).toISOString().slice(0, 10);

// Brain's count has no dates and its list can be 46 MB, so one count per repository and day is kept here: the last 7 days
// and, as the base, the newest one from 7 or more days ago. Returns what is kept.
function keep(home: string, counts: Map<string, number>): Counts {
  const today = dayOf(Date.now());
  const oldest = dayOf(Date.now() - WEEK * DAY_MS);
  const file = join(home, FILE);
  return replaceFile(home, file, block, () => {
    let had: Record<string, unknown> = {};
    try {
      had = readObject(file) ?? {};
    } catch {
      // A damaged one only holds counts: it starts anew.
    }
    const kept: Counts = {};
    for (const repo of new Set([...Object.keys(had), ...counts.keys()])) {
      const counted = Object.entries(fieldsOf(had[repo])).filter((d): d is [string, number] => d[0] <= today && typeof d[1] === 'number');
      const base = counted.map((d) => d[0]).filter((day) => day <= oldest).sort().at(-1) ?? oldest;
      const days = counted.filter((d) => d[0] >= base);
      const now = counts.get(repo);
      const all = Object.fromEntries(now === undefined ? days : [...days, [today, now]]);
      if (Object.keys(all).length > 0) kept[repo] = all;
    }
    return [kept, kept];
  });
}

function added(days: Record<string, number>, now: number): NonNullable<AgentRepo['memories']> {
  const first = Object.keys(days).sort()[0]!;
  const oldest = dayOf(Date.now() - WEEK * DAY_MS);
  const count = Math.max(0, now - days[first]!);
  // Nothing new since longer ago is also nothing new in 7 days.
  return { added: count, since: first === oldest || (first < oldest && count === 0) ? null : first };
}

async function ownCommits(dir: string, set: EntireOptions): Promise<{ commits: number; recorded: number }> {
  // git ends with 1 when no address is set; then nothing here is the owner's.
  const email = (await git(dir, ['config', '--get', 'user.email'], set).catch((error: unknown) => {
    if ((error as { code?: unknown }).code !== 1) throw error;
    return '';
  })).trim();
  if (email === '') return { commits: 0, recorded: 0 };
  const made = await log(dir, ['--branches', '--no-merges', '--since=' + new Date(Date.now() - WEEK * DAY_MS).toISOString(), '--fixed-strings', '--author=<' + email + '>'], set);
  return { commits: made.length, recorded: made.filter((c) => c.checkpoints.length > 0).length };
}

// Entire reads the settings of each worktree. Where only the main checkout has some, the project is set up all the same.
const isSetUp = ({ dir, shared }: Repo, set: EntireOptions): boolean => [dir, dirname(shared)].some((folder) => {
  const own = ownOf(folder, shared, set);
  return own.settings !== null || own.everywhere;
});

async function localRows({ set, home, checkouts, outgoing }: AgentsSource, fail: (repo: string, text: string) => void): Promise<Pick<Agents, 'repos' | 'brain'>> {
  const { brain } = await brainData(checkouts, set);
  const each = [...new Map(checkouts.map((r) => [r.name.toLowerCase(), r])).values()];
  const counts = new Map<string, number>();
  const served = new Map<string, number | null>();
  const rows: AgentRepo[] = [];
  await pooled(each, async (repo) => {
    const { name, dir } = repo;
    const key = name.toLowerCase();
    if (brain) {
      const got = await tell(['brain', 'memories', 'status', '--json'], { ...set, cwd: dir });
      const value = got.ok ? fieldsOf(got.value) : {};
      const { facts } = fieldsOf(value.totals);
      if (Number.isSafeInteger(facts)) {
        counts.set(key, facts as number);
        served.set(key, timeOf(fieldsOf(value.vitality).last_served_at));
      } else fail(name, got.ok ? 'Brain does not say how many memories there are' : got.text);
    }
    let own: Awaited<ReturnType<typeof ownCommits>>;
    try {
      own = await ownCommits(dir, set);
    } catch {
      fail(name, 'git could not list its commits');
      return;
    }
    if (own.commits === 0) return;
    const marks: Mark[] = own.recorded >= own.commits * RECORDED ? [] : [isSetUp(repo, set) ? 'checkpoints' : 'setup'];
    const sent = marks.includes('setup') ? null : await outgoing(name);
    rows.push({ repo: name, ...own, waiting: sent?.ids.size ?? null, upload: sent?.upload ?? null, memories: null, asked: served.get(key) ?? null, marks });
  });
  let kept: Counts = {};
  try {
    if (counts.size > 0) kept = keep(home, counts);
  } catch {
    fail('', 'the counts of memories could not be kept');
  }
  for (const row of rows) {
    const key = row.repo.toLowerCase();
    const days = kept[key];
    if (days !== undefined && counts.has(key)) row.memories = added(days, counts.get(key)!);
    if (row.upload !== 'off' && (row.waiting ?? 0) > WAITING_MAX) row.marks.push('waiting');
    if (row.memories !== null && row.memories.since === null && row.memories.added === 0) row.marks.push('memories');
  }
  return { brain, repos: rows.sort((a, b) => b.commits - a.commits || a.repo.localeCompare(b.repo)) };
}

// Entire lists a session once for each repository it worked in.
async function sessionsOf({ set, handles }: AgentsSource): Promise<Answer<AgentSession[]>> {
  const got = await ask('/api/v1/me/sessions?limit=200', {}, set);
  if (!got.ok) return got;
  const { sessions } = fieldsOf(got.value);
  if (!Array.isArray(sessions)) return failed('unknown', 'no list of sessions');
  const month = Date.now() - 30 * DAY_MS;
  const found = new Map<string, AgentSession>();
  for (const s of listOf(sessions)) {
    const id = said(s.sessionId);
    const at = timeOf(s.lastActivityAt) ?? timeOf(s.startedAt);
    if (id === '' || at === null || at < month) continue;
    const row = found.get(id) ?? { id, handle: null, name: '', agent: '', repos: [], at };
    const repo = said(s.repo_full_name);
    if (repo !== '' && !row.repos.includes(repo)) row.repos.push(repo);
    row.name ||= said(s.customName) || said(s.displayName);
    row.agent ||= said(s.agent);
    row.at = Math.max(row.at, at);
    found.set(id, row);
  }
  const known = await handles([...found.keys()]);
  return { ok: true, value: [...found.values()].map((s) => ({ ...s, handle: known[s.id] ?? null })).sort((a, b) => b.at - a.at) };
}

// What is on this computer does not wait for Entire.
export async function agentsOf(source: AgentsSource, put: (value: Agents) => void): Promise<Answer<Agents>> {
  const wrong: Agents['failed'] = [];
  const [sessions, local] = await Promise.all([sessionsOf(source), localRows(source, (repo, text) => wrong.push({ repo, text })).then((got) => {
    put({ ...got, sessions: null, failed: [...wrong] });
    return got;
  })]);
  if (!sessions.ok) wrong.push({ repo: '', text: sessions.text });
  return { ok: true, value: { ...local, sessions: sessions.ok ? sessions.value : null, failed: wrong } };
}
