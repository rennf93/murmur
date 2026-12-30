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
  // Brain and Entire have not answered for it yet: waiting, upload, memories and asked are null until then.
  asking: boolean;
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

type Found = { checkout: Repo; row: AgentRepo };
type Fail = (repo: string, text: string) => void;

// What git and the settings say, the most commits first.
async function gitRows({ set, checkouts }: AgentsSource, fail: Fail): Promise<Found[]> {
  const found: Found[] = [];
  await pooled([...new Map(checkouts.map((r) => [r.name.toLowerCase(), r])).values()], async (checkout) => {
    const { name, dir } = checkout;
    let own: Awaited<ReturnType<typeof ownCommits>>;
    try {
      own = await ownCommits(dir, set);
    } catch {
      fail(name, 'git could not list its commits');
      return;
    }
    if (own.commits === 0) return;
    const marks: Mark[] = own.recorded >= own.commits * RECORDED ? [] : [isSetUp(checkout, set) ? 'checkpoints' : 'setup'];
    found.push({ checkout, row: { repo: name, ...own, waiting: null, upload: null, memories: null, asked: null, asking: true, marks } });
  });
  return found.sort((a, b) => b.row.commits - a.row.commits || a.row.repo.localeCompare(b.row.repo));
}

// Brain's count of one repository; null when it did not say.
async function countOf({ name, dir }: Repo, set: EntireOptions, fail: Fail): Promise<{ facts: number; asked: number | null } | null> {
  const got = await tell(['brain', 'memories', 'status', '--json'], { ...set, cwd: dir });
  const value = got.ok ? fieldsOf(got.value) : {};
  const { facts } = fieldsOf(value.totals);
  if (Number.isSafeInteger(facts)) return { facts: facts as number, asked: timeOf(fieldsOf(value.vitality).last_served_at) };
  fail(name, got.ok ? 'Brain does not say how many memories there are' : got.text);
  return null;
}

// The row with what Brain and Entire said.
function complete(row: AgentRepo, count: Awaited<ReturnType<typeof countOf>>, sent: Outgoing | null, days: Counts[string] | undefined): AgentRepo {
  const memories = count === null || days === undefined ? null : added(days, count.facts);
  const marks = [...row.marks];
  if (sent !== null && sent.upload !== 'off' && sent.ids.size > WAITING_MAX) marks.push('waiting');
  if (memories !== null && memories.since === null && memories.added === 0) marks.push('memories');
  return { ...row, waiting: sent?.ids.size ?? null, upload: sent?.upload ?? null, memories, asked: count?.asked ?? null, asking: false, marks };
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

// What git says goes first; then each repository with commits is filled as Brain and Entire answer for it.
export async function agentsOf(source: AgentsSource, put: (value: Agents) => void): Promise<Answer<Agents>> {
  const { set, home, checkouts, outgoing } = source;
  const now: Agents = { repos: [], sessions: null, brain: true, failed: [] };
  const fail: Fail = (repo, text) => void now.failed.push({ repo, text });
  let listed = false;
  // Copies, so what was handed on stays as it was. Before git has answered there is nothing to hand on.
  const show = (): void => {
    if (listed) put({ ...now, repos: [...now.repos], failed: [...now.failed] });
  };
  // Any one checkout tells whether Brain is there.
  const brain = brainData(checkouts.slice(0, 1), set).then((got) => (now.brain = got.brain));
  const sessions = sessionsOf(source).then((got) => {
    if (!got.ok) return fail('', got.text);
    now.sessions = got.value;
    show();
  });
  let unkept = false;
  const kept = (key: string, facts: number): Counts[string] | undefined => {
    try {
      return keep(home, new Map([[key, facts]]))[key];
    } catch {
      if (!unkept) fail('', 'the counts of memories could not be kept');
      unkept = true;
      return undefined;
    }
  };
  const rows = async (): Promise<void> => {
    const found = await gitRows(source, fail);
    now.repos = found.map((f) => f.row);
    listed = true;
    show();
    await pooled([...found.entries()], async ([i, { checkout, row }]) => {
      const [count, sent] = await Promise.all([
        brain.then((there) => (there ? countOf(checkout, set, fail) : null)),
        row.marks.includes('setup') ? null : outgoing(row.repo),
      ]);
      now.repos[i] = complete(row, count, sent, count === null ? undefined : kept(row.repo.toLowerCase(), count.facts));
      show();
    });
  };
  await Promise.all([rows(), sessions, brain]);
  return { ok: true, value: now };
}
